import { stat, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, extname, isAbsolute, join, resolve } from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { UserFacingError } from "../errors.js";
/** A PDF bigger than this is refused (a module PDF or past paper is a few MB). */
export const MAX_PDF_BYTES = 200 * 1024 * 1024;
/** Pages per read_pdf call: with page pictures, and text only. */
export const MAX_PAGES_WITH_IMAGES = 4;
export const MAX_PAGES_TEXT_ONLY = 20;
/** Width of a page picture sent to the AI: readable, about 2,000 tokens a page. */
const PAGE_IMAGE_WIDTH = 1100;
/** Crops are rendered at this resolution, then capped so the long side stays under MAX_CROP_SIDE. */
const CROP_DPI = 200;
const MAX_CROP_SIDE = 2400;
const PREVIEW_SIDE = 700;
let pdfjs = null;
/** pdfjs is large; load it on first use so the server starts fast. */
const loadPdfJs = () => (pdfjs ??= import("pdfjs-dist/legacy/build/pdf.mjs"));
/** pdfjs reads its wasm decoders (JBIG2 scans in past papers), fonts and cmaps from disk by path. */
function assetDirs() {
    const root = dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));
    const dir = (name) => `${join(root, name)}/`.replace(/\\/g, "/");
    return { wasmUrl: dir("wasm"), standardFontDataUrl: dir("standard_fonts"), cMapUrl: dir("cmaps") };
}
/** Accepts a plain path, a quoted path or a file:// link. Returns an absolute path. */
export function normalisePdfPath(input) {
    let path = input.trim().replace(/^["']|["']$/g, "");
    if (path.startsWith("file://"))
        path = decodeURIComponent(new URL(path).pathname).replace(/^\/([A-Za-z]:)/, "$1");
    if (!isAbsolute(path))
        throw new UserFacingError("Give the full path to the PDF on this computer, e.g. C:\\Users\\you\\Downloads\\topic.pdf.");
    if (extname(path).toLowerCase() !== ".pdf")
        throw new UserFacingError("Only .pdf files can be read.");
    return resolve(path);
}
/** The last few opened PDFs, so reading page by page does not re-parse the file. */
const cache = new Map();
const CACHE_SIZE = 3;
async function openPdf(input) {
    const path = normalisePdfPath(input);
    let info;
    try {
        info = await stat(path);
    }
    catch {
        throw new UserFacingError(`No PDF found at ${path}.`);
    }
    if (!info.isFile())
        throw new UserFacingError(`${path} is not a file.`);
    if (info.size > MAX_PDF_BYTES)
        throw new UserFacingError("This PDF is larger than 200 MB. Split it and read the parts.");
    const hit = cache.get(path);
    if (hit && hit.mtimeMs === info.mtimeMs) {
        cache.delete(path);
        cache.set(path, hit);
        return { path, doc: await hit.doc };
    }
    if (hit)
        hit.close();
    let destroy = null;
    let closed = false;
    const doc = (async () => {
        const { getDocument } = await loadPdfJs();
        const data = new Uint8Array(await readFile(path));
        const task = getDocument({ data, ...assetDirs(), cMapPacked: true, verbosity: 0 });
        destroy = () => task.destroy();
        if (closed)
            void destroy().catch(() => undefined);
        return task.promise;
    })();
    const entry = {
        mtimeMs: info.mtimeMs,
        doc,
        close: () => {
            closed = true;
            if (destroy)
                void destroy().catch(() => undefined);
        },
    };
    cache.set(path, entry);
    while (cache.size > CACHE_SIZE) {
        const [oldest, old] = cache.entries().next().value;
        cache.delete(oldest);
        old.close();
    }
    try {
        return { path, doc: await doc };
    }
    catch {
        if (cache.get(path) === entry)
            cache.delete(path);
        entry.close();
        throw new UserFacingError("This PDF could not be opened. It may be damaged or password-protected.");
    }
}
/** The page's text in reading order: lines top to bottom, words left to right. */
async function pageText(page) {
    const content = await page.getTextContent();
    const items = content.items.filter((i) => typeof i.str === "string" && i.str.length > 0);
    const lines = [];
    for (const item of items) {
        const x = item.transform[4] ?? 0;
        const y = item.transform[5] ?? 0;
        const line = lines.find((l) => Math.abs(l.y - y) <= 2.5);
        const part = { x, end: x + item.width, str: item.str };
        if (line)
            line.parts.push(part);
        else
            lines.push({ y, parts: [part] });
    }
    lines.sort((a, b) => b.y - a.y);
    return lines
        .map((l) => {
        l.parts.sort((a, b) => a.x - b.x);
        let out = "";
        let end = -Infinity;
        for (const p of l.parts) {
            if (out && p.x - end > 1.5 && !out.endsWith(" ") && !p.str.startsWith(" "))
                out += " ";
            out += p.str;
            end = p.end;
        }
        return out.trimEnd();
    })
        .filter((l) => l.trim())
        .join("\n");
}
async function render(page, scale, region) {
    const viewport = page.getViewport({ scale });
    const width = Math.max(1, Math.round(region?.width ?? viewport.width));
    const height = Math.max(1, Math.round(region?.height ?? viewport.height));
    const canvas = createCanvas(width, height);
    const context = canvas.getContext("2d");
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);
    if (region)
        context.translate(-region.x, -region.y);
    await page.render({
        canvas: canvas,
        canvasContext: context,
        viewport,
        background: "#ffffff",
    }).promise;
    return canvas;
}
export async function readPdf(input, from, to, withImages) {
    const { path, doc } = await openPdf(input);
    const max = withImages ? MAX_PAGES_WITH_IMAGES : MAX_PAGES_TEXT_ONLY;
    if (from < 1 || from > doc.numPages)
        throw new UserFacingError(`This PDF has ${doc.numPages} pages; from_page must be 1 to ${doc.numPages}.`);
    const last = Math.min(to ?? from + max - 1, from + max - 1, doc.numPages);
    if (last < from)
        throw new UserFacingError("to_page must not be before from_page.");
    const pages = [];
    for (let n = from; n <= last; n += 1) {
        const page = await doc.getPage(n);
        try {
            const read = { number: n, text: await pageText(page) };
            if (withImages) {
                const scale = PAGE_IMAGE_WIDTH / page.getViewport({ scale: 1 }).width;
                read.image = await (await render(page, scale)).encode("jpeg", 78);
            }
            pages.push(read);
        }
        finally {
            page.cleanup();
        }
    }
    return { path, pageCount: doc.numPages, pages };
}
export async function cropPdf(input, pageNumber, box) {
    if (!(box.right > box.left && box.bottom > box.top))
        throw new UserFacingError("The box is empty: right must be more than left, and bottom more than top.");
    if ((box.right - box.left) * (box.bottom - box.top) < 0.0004)
        throw new UserFacingError("The box is too small to be a picture. Check the fractions (0 to 1 of the page).");
    const { doc } = await openPdf(input);
    if (pageNumber < 1 || pageNumber > doc.numPages)
        throw new UserFacingError(`This PDF has ${doc.numPages} pages; page must be 1 to ${doc.numPages}.`);
    const page = await doc.getPage(pageNumber);
    try {
        const base = page.getViewport({ scale: 1 });
        const boxWidth = (box.right - box.left) * base.width;
        const boxHeight = (box.bottom - box.top) * base.height;
        const scale = Math.min(CROP_DPI / 72, MAX_CROP_SIDE / Math.max(boxWidth, boxHeight));
        const full = page.getViewport({ scale });
        const region = {
            x: Math.floor(box.left * full.width),
            y: Math.floor(box.top * full.height),
            width: Math.ceil((box.right - box.left) * full.width),
            height: Math.ceil((box.bottom - box.top) * full.height),
        };
        const canvas = await render(page, scale, region);
        const png = await canvas.encode("png");
        const shrink = Math.min(1, PREVIEW_SIDE / Math.max(region.width, region.height));
        const small = createCanvas(Math.max(1, Math.round(region.width * shrink)), Math.max(1, Math.round(region.height * shrink)));
        small.getContext("2d").drawImage(canvas, 0, 0, small.width, small.height);
        return { png, preview: await small.encode("png"), width: region.width, height: region.height };
    }
    finally {
        page.cleanup();
    }
}
