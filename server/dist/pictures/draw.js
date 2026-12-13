import { createCanvas, GlobalFonts, loadImage } from "@napi-rs/canvas";
import { UserFacingError } from "../errors.js";
/**
 * Pictures for new questions (draw_picture): line graphs and bar charts drawn from numbers, and simple line
 * diagrams from SVG. Everything is drawn on this computer and checked in code before anything is uploaded:
 * the number of pictures, blank pictures, pictures that look the same, values outside their axes, text too
 * small to read or overlapping, and SVG that links to files or runs code.
 */
const FONT = ["Arial", "Helvetica", "Liberation Sans", "DejaVu Sans"].find((f) => GlobalFonts.has(f)) ?? "sans-serif";
const font = (px, bold = false) => `${bold ? "bold " : ""}${px}px "${FONT}"`;
/** Picture sizes in pixels. "four" is a 2 × 2 grid labelled Image 1 to Image 4 by this code, never by the AI. */
export const LAYOUTS = {
    single: { width: 1000, height: 760, panels: 1, maxTicks: 10 },
    four: { width: 1200, height: 1160, panels: 4, maxTicks: 8 },
};
/** Text is at least this share of the picture's width (25 px single, 30 px four), so it stays readable scaled down. */
const MIN_TEXT_RATIO = 0.025;
const PREVIEW_WIDTH = 900;
export const MAX_SVG_LENGTH = 60_000;
/** Below this share of dark pixels a picture counts as blank; below this share of changed pixels two look the same. */
const BLANK_RATIO = 0.002;
const SAME_RATIO = 0.002;
const DASHES = [[], [16, 10], [4, 8], [16, 8, 4, 8]];
export function textSize(layout) {
    return Math.ceil(LAYOUTS[layout].width * MIN_TEXT_RATIO);
}
/** Where each picture goes: the whole picture, or one cell of the 2 × 2 grid under its label band. */
function panelRects(layout) {
    const { width, height } = LAYOUTS[layout];
    if (layout === "single")
        return [{ x: 20, y: 20, w: width - 40, h: height - 40 }];
    const cellW = width / 2;
    const cellH = height / 2;
    const band = 64;
    return [0, 1, 2, 3].map((i) => {
        const cell = { x: (i % 2) * cellW, y: Math.floor(i / 2) * cellH, w: cellW, h: cellH };
        return { x: cell.x + 16, y: cell.y + band, w: cellW - 32, h: cellH - band - 16, cell };
    });
}
/** Up to 4 decimals, no float noise: 0.30000000000000004 -> "0.3". */
export function formatNumber(v) {
    return String(Number(v.toFixed(4)));
}
function niceStep(range, maxTicks) {
    const raw = range / Math.max(1, maxTicks - 1);
    const mag = 10 ** Math.floor(Math.log10(raw));
    for (const m of [1, 2, 2.5, 5, 10])
        if (m * mag >= raw - 1e-12)
            return m * mag;
    return 10 * mag;
}
/** The numbered marks of an axis, or a problem when there would be too many or too few. */
function axisTicks(axis, maxTicks, name, problems) {
    const step = axis.step ?? niceStep(axis.max - axis.min, maxTicks);
    const start = Math.ceil(axis.min / step - 1e-9) * step;
    const ticks = [];
    for (let i = 0; start + i * step <= axis.max + step * 1e-9 && i <= 1000; i++)
        ticks.push(Number((start + i * step).toFixed(10)));
    if (ticks.length > maxTicks + 1) {
        problems.push(`the ${name} would have ${ticks.length} numbered marks; use a step of at least ${formatNumber(niceStep(axis.max - axis.min, maxTicks))} so there are at most ${maxTicks + 1}`);
        return null;
    }
    if (ticks.length < 2) {
        problems.push(`the ${name} step is too big: it gives fewer than 2 numbered marks`);
        return null;
    }
    return ticks;
}
const finite = (v) => typeof v === "number" && Number.isFinite(v);
function checkAxis(axis, name, problems) {
    if (!axis || typeof axis !== "object") {
        problems.push(`it needs ${name}: {label, min, max} (step optional)`);
        return false;
    }
    if (typeof axis.label !== "string" || !axis.label.trim())
        problems.push(`${name} needs a label with the quantity and unit, e.g. "Temperature / °C"`);
    if (!finite(axis.min) || !finite(axis.max) || axis.min >= axis.max) {
        problems.push(`${name}: min must be a number less than max`);
        return false;
    }
    if (axis.step !== undefined && !(finite(axis.step) && axis.step > 0)) {
        problems.push(`${name}: step must be a positive number`);
        return false;
    }
    return true;
}
const inRange = (v, axis) => v >= axis.min - 1e-9 && v <= axis.max + 1e-9;
/** Checks that need no drawing: the fields each kind needs, and every value inside its axes. */
function checkFields(p) {
    const problems = [];
    const extra = (fields) => fields.filter((f) => p[f] !== undefined);
    if (p.kind === "line_graph") {
        const wrong = extra(["bars", "svg", "x_label"]);
        if (wrong.length)
            problems.push(`a line_graph has no ${wrong.join(" or ")}`);
        const xOk = checkAxis(p.x_axis, "x_axis", problems);
        const yOk = checkAxis(p.y_axis, "y_axis", problems);
        if (!Array.isArray(p.lines) || !p.lines.length) {
            problems.push("a line_graph needs lines: [{points: [{x, y}, ...]}]");
            return problems;
        }
        if (p.lines.length > 1 && p.lines.some((l) => typeof l.label !== "string" || !l.label.trim()))
            problems.push("with more than one line, every line needs a label for the key");
        p.lines.forEach((line, n) => {
            const which = p.lines.length > 1 ? `line ${n + 1}` : "the line";
            const pts = Array.isArray(line.points) ? line.points : [];
            if (pts.length < 2)
                problems.push(`${which} needs at least 2 points`);
            if (pts.some((q, i) => i > 0 && !(q.x > pts[i - 1].x)))
                problems.push(`${which}: the points must go from left to right (each x larger than the one before)`);
            const outside = pts.filter((q) => (xOk && !inRange(q.x, p.x_axis)) || (yOk && !inRange(q.y, p.y_axis)));
            if (outside.length)
                problems.push(`${which} has points outside the axes: ${outside.slice(0, 4).map((q) => `(${formatNumber(q.x)}, ${formatNumber(q.y)})`).join(", ")}`);
        });
    }
    else if (p.kind === "bar_chart") {
        const wrong = extra(["lines", "svg", "x_axis"]);
        if (wrong.length)
            problems.push(`a bar_chart has no ${wrong.join(" or ")} (its categories go in bars, their name in x_label)`);
        const yOk = checkAxis(p.y_axis, "y_axis", problems);
        if (!Array.isArray(p.bars) || p.bars.length < 2) {
            problems.push("a bar_chart needs at least 2 bars: [{label, value}]");
            return problems;
        }
        const outside = p.bars.filter((b) => yOk && !inRange(b.value, p.y_axis));
        if (outside.length)
            problems.push(`these bars are outside the y_axis: ${outside.slice(0, 4).map((b) => `${b.label} = ${formatNumber(b.value)}`).join(", ")}`);
        const labels = p.bars.map((b) => String(b.label).trim().toLowerCase());
        if (new Set(labels).size !== labels.length)
            problems.push("two bars have the same label");
    }
    else if (p.kind === "diagram") {
        const wrong = extra(["lines", "bars", "x_axis", "y_axis"]);
        if (wrong.length)
            problems.push(`a diagram has no ${wrong.join(" or ")}`);
        if (typeof p.svg !== "string" || !p.svg.trim())
            problems.push("a diagram needs svg");
        else
            problems.push(...svgProblems(p.svg));
    }
    else {
        problems.push('kind must be "line_graph", "bar_chart" or "diagram"');
    }
    return problems;
}
const UNSAFE_SVG = [
    [/<\s*script/i, "it has a <script>"],
    [/<\s*foreignObject/i, "it has a <foreignObject>"],
    [/<\s*image\b/i, "it has an <image>: draw with shapes, lines and text only, never a photo or another picture"],
    [/\son[a-z]+\s*=/i, "it has an event attribute such as onload"],
    [/(?:href|src)\s*=\s*["']\s*(?:[a-z][a-z0-9+.-]*:|\/\/)/i, "it links to a file or website"],
    [/url\(\s*["']?\s*(?:[a-z][a-z0-9+.-]*:|\/\/)/i, "it links to a file or website"],
    [/@import/i, "it imports a style sheet"],
    [/<!(?:ENTITY|DOCTYPE)/i, "it has a DOCTYPE or ENTITY"],
];
function svgProblems(svg) {
    const problems = [];
    if (svg.length > MAX_SVG_LENGTH)
        problems.push(`the svg is too long (${svg.length} characters, at most ${MAX_SVG_LENGTH}): simplify the diagram`);
    if (!/^\s*(?:<\?xml[^>]*\?>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg\b/i.test(svg))
        problems.push("the svg must start with <svg");
    if (!viewBoxOf(svg))
        problems.push('the <svg> needs a viewBox with a positive width and height, e.g. viewBox="0 0 400 300"');
    for (const [pattern, message] of UNSAFE_SVG)
        if (pattern.test(svg))
            problems.push(message);
    return problems;
}
function viewBoxOf(svg) {
    const root = /<svg\b[^>]*>/i.exec(svg)?.[0] ?? "";
    const m = /\bviewBox\s*=\s*["']\s*([-+\d.eE]+)[\s,]+([-+\d.eE]+)[\s,]+([-+\d.eE]+)[\s,]+([-+\d.eE]+)\s*["']/.exec(root);
    if (!m)
        return null;
    const [w, h] = [Number(m[3]), Number(m[4])];
    return w > 0 && h > 0 ? { w, h } : null;
}
/** Every font size the SVG asks for, in its own units. Text with none is 16, the SVG default. */
function svgFontSizes(svg) {
    const sizes = [];
    for (const m of svg.matchAll(/font-size\s*(?:=\s*["']\s*|:\s*)([\d.]+)\s*(px|pt|em|rem|%)?/gi)) {
        const v = Number(m[1]);
        const unit = (m[2] ?? "px").toLowerCase();
        sizes.push(unit === "pt" ? v * 4 / 3 : unit === "em" || unit === "rem" ? v * 16 : unit === "%" ? 16 * v / 100 : v);
    }
    if (/<\s*(?:text|tspan)\b/i.test(svg) && !sizes.length)
        sizes.push(16);
    return sizes;
}
function blankCanvas(w, h) {
    const canvas = createCanvas(w, h);
    const g = canvas.getContext("2d");
    g.fillStyle = "white";
    g.fillRect(0, 0, w, h);
    g.fillStyle = "black";
    g.strokeStyle = "black";
    return { canvas, g };
}
async function drawDiagram(p, w, h, base) {
    const problems = [];
    const box = viewBoxOf(p.svg);
    const scale = Math.min(w / box.w, h / box.h);
    const small = svgFontSizes(p.svg).filter((s) => s * scale < base - 0.01);
    if (small.length) {
        const smallest = Math.min(...small);
        problems.push(`its text is too small to read: font-size ${formatNumber(smallest)} becomes about ${Math.round(smallest * scale)} px; use font-size ${Math.ceil(base / scale)} or more for this viewBox`);
    }
    const fitW = Math.max(1, Math.round(box.w * scale));
    const fitH = Math.max(1, Math.round(box.h * scale));
    const sized = p.svg.replace(/<svg\b([^>]*)>/i, (_, attrs) => `<svg${attrs.replace(/\s(?:width|height)\s*=\s*["'][^"']*["']/gi, "")} width="${fitW}" height="${fitH}">`);
    const { canvas, g } = blankCanvas(w, h);
    try {
        const image = await loadImage(Buffer.from(sized, "utf8"));
        g.drawImage(image, Math.round((w - fitW) / 2), Math.round((h - fitH) / 2), fitW, fitH);
    }
    catch {
        problems.push("the svg could not be drawn: check that it is valid SVG");
    }
    return { canvas, problems };
}
function marker(g, kind, x, y) {
    const r = 7;
    g.beginPath();
    if (kind === 0)
        g.arc(x, y, r, 0, Math.PI * 2);
    else if (kind === 1)
        g.rect(x - r, y - r, 2 * r, 2 * r);
    else if (kind === 2) {
        g.moveTo(x, y - r - 1);
        g.lineTo(x + r + 1, y + r);
        g.lineTo(x - r - 1, y + r);
        g.closePath();
    }
    else {
        g.moveTo(x - r, y - r);
        g.lineTo(x + r, y + r);
        g.moveTo(x + r, y - r);
        g.lineTo(x - r, y + r);
        g.setLineDash([]);
        g.stroke();
        return;
    }
    g.fill();
}
/** A line graph or bar chart: title, key, axes with numbered marks, then the data. Overlaps are problems. */
function drawChart(p, w, h, base, maxTicks) {
    const problems = [];
    const { canvas, g } = blankCanvas(w, h);
    const pad = 6;
    let top = pad;
    g.textBaseline = "alphabetic";
    if (p.title?.trim()) {
        g.font = font(base + 2, true);
        if (g.measureText(p.title.trim()).width > w - 2 * pad)
            problems.push("the title is too long to fit: shorten it");
        g.textAlign = "center";
        g.fillText(p.title.trim(), w / 2, top + base + 2);
        top += base + 2 + 14;
    }
    const lines = p.kind === "line_graph" ? p.lines : null;
    if (lines && lines.length > 1) {
        g.font = font(base);
        const entries = lines.map((l) => ({ label: l.label.trim(), width: 52 + g.measureText(l.label.trim()).width }));
        const total = entries.reduce((s, e) => s + e.width, 0) + 28 * (entries.length - 1);
        if (total > w - 2 * pad)
            problems.push("the key (the line labels) is too long to fit: shorten the labels");
        let x = Math.max(pad, (w - total) / 2);
        const y = top + base * 0.65;
        entries.forEach((e, i) => {
            g.lineWidth = 3;
            g.setLineDash(DASHES[i]);
            g.beginPath();
            g.moveTo(x, y);
            g.lineTo(x + 40, y);
            g.stroke();
            g.setLineDash([]);
            marker(g, i, x + 20, y);
            g.textAlign = "left";
            g.fillText(e.label, x + 48, y + base * 0.35);
            x += e.width + 28;
        });
        top += base + 16;
    }
    const yTicks = axisTicks(p.y_axis, maxTicks, "y_axis", problems);
    const xTicks = lines ? axisTicks(p.x_axis, maxTicks, "x_axis", problems) : null;
    if (!yTicks || (lines && !xTicks))
        return { canvas, problems };
    g.font = font(base);
    const yTickWidth = Math.max(...yTicks.map((t) => g.measureText(formatNumber(t)).width));
    const xLabel = (lines ? p.x_axis.label : p.x_label)?.trim();
    const plot = { x: pad + base + 14 + yTickWidth + 10, y: top + base / 2 };
    plot.w = w - pad - base / 2 - plot.x;
    plot.h = h - pad - (xLabel ? base + 12 : 0) - base - 14 - plot.y;
    if (plot.w < 150 || plot.h < 120) {
        problems.push("there is too much text around the graph: shorten the title, labels or key");
        return { canvas, problems };
    }
    const Y = (v) => plot.y + plot.h - ((v - p.y_axis.min) / (p.y_axis.max - p.y_axis.min)) * plot.h;
    // Vertical axis: label, grid lines and numbers.
    g.save();
    g.translate(pad + base * 0.8, plot.y + plot.h / 2);
    g.rotate(-Math.PI / 2);
    g.textAlign = "center";
    if (g.measureText(p.y_axis.label.trim()).width > plot.h)
        problems.push("the y_axis label is too long to fit: shorten it");
    g.fillText(p.y_axis.label.trim(), 0, 0);
    g.restore();
    if (plot.h / (yTicks.length - 1) < base * 1.15)
        problems.push("the y_axis numbers would overlap: use a larger step");
    g.lineWidth = 1;
    g.strokeStyle = "#c8c8c8";
    g.textAlign = "right";
    for (const t of yTicks) {
        g.beginPath();
        g.moveTo(plot.x, Y(t));
        g.lineTo(plot.x + plot.w, Y(t));
        g.stroke();
        g.fillText(formatNumber(t), plot.x - 8, Y(t) + base * 0.35);
    }
    const underAxis = plot.y + plot.h + base + 6;
    g.textAlign = "center";
    if (lines) {
        const X = (v) => plot.x + ((v - p.x_axis.min) / (p.x_axis.max - p.x_axis.min)) * plot.w;
        const widths = xTicks.map((t) => g.measureText(formatNumber(t)).width);
        if (xTicks.some((t, i) => i > 0 && X(t) - X(xTicks[i - 1]) < (widths[i] + widths[i - 1]) / 2 + 8))
            problems.push("the x_axis numbers would overlap: use a larger step");
        for (const t of xTicks) {
            g.beginPath();
            g.moveTo(X(t), plot.y);
            g.lineTo(X(t), plot.y + plot.h);
            g.stroke();
            g.fillText(formatNumber(t), X(t), underAxis);
        }
        g.strokeStyle = "black";
        lines.forEach((line, i) => {
            g.lineWidth = 3;
            g.setLineDash(DASHES[i]);
            g.beginPath();
            line.points.forEach((q, j) => (j ? g.lineTo(X(q.x), Y(q.y)) : g.moveTo(X(q.x), Y(q.y))));
            g.stroke();
            g.setLineDash([]);
            for (const q of line.points)
                marker(g, i, X(q.x), Y(q.y));
        });
    }
    else {
        const slot = plot.w / p.bars.length;
        const zero = Math.min(Math.max(0, p.y_axis.min), p.y_axis.max);
        g.lineWidth = 2;
        p.bars.forEach((bar, i) => {
            const label = String(bar.label).trim();
            if (g.measureText(label).width > slot - 6)
                problems.push(`the bar label "${label}" is too long to fit under its bar: shorten it`);
            const x = plot.x + slot * i + slot * 0.2;
            const barTop = Math.min(Y(bar.value), Y(zero));
            const height = Math.abs(Y(bar.value) - Y(zero));
            g.fillStyle = "#bdbdbd";
            g.fillRect(x, barTop, slot * 0.6, height);
            g.strokeStyle = "black";
            g.strokeRect(x, barTop, slot * 0.6, height);
            g.fillStyle = "black";
            g.fillText(label, plot.x + slot * (i + 0.5), underAxis);
        });
    }
    if (xLabel) {
        if (g.measureText(xLabel).width > plot.w)
            problems.push(`the ${lines ? "x_axis label" : "x_label"} is too long to fit: shorten it`);
        g.fillText(xLabel, plot.x + plot.w / 2, h - pad - 4);
    }
    g.strokeStyle = "black";
    g.lineWidth = 2;
    g.setLineDash([]);
    g.beginPath();
    g.moveTo(plot.x, plot.y);
    g.lineTo(plot.x, plot.y + plot.h);
    g.lineTo(plot.x + plot.w, plot.y + plot.h);
    g.stroke();
    return { canvas, problems };
}
function darkShare(canvas) {
    const { data } = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
    let dark = 0;
    for (let i = 0; i < data.length; i += 4)
        if (data[i] * 0.3 + data[i + 1] * 0.59 + data[i + 2] * 0.11 < 200)
            dark += 1;
    return dark / (data.length / 4);
}
function changedShare(a, b) {
    const da = a.getContext("2d").getImageData(0, 0, a.width, a.height).data;
    const db = b.getContext("2d").getImageData(0, 0, b.width, b.height).data;
    let changed = 0;
    for (let i = 0; i < da.length; i += 4) {
        const la = da[i] * 0.3 + da[i + 1] * 0.59 + da[i + 2] * 0.11;
        const lb = db[i] * 0.3 + db[i + 1] * 0.59 + db[i + 2] * 0.11;
        if (Math.abs(la - lb) > 64)
            changed += 1;
    }
    return changed / (da.length / 4);
}
/**
 * Draws the picture and checks it. Throws a UserFacingError listing every problem, so nothing wrong is uploaded.
 * Returns the PNG, a smaller preview for the AI to check by eye, and what the code checked.
 */
export async function drawPicture(layout, panels) {
    const spec = LAYOUTS[layout];
    if (!spec)
        throw new UserFacingError('Nothing drawn. layout must be "single" or "four".');
    if (panels.length !== spec.panels)
        throw new UserFacingError(`Nothing drawn. layout "${layout}" needs exactly ${spec.panels} picture${spec.panels > 1 ? "s" : ""} in panels; you sent ${panels.length}.`);
    const base = textSize(layout);
    const rects = panelRects(layout);
    const name = (i) => (layout === "four" ? `Image ${i + 1}` : "The picture");
    const problems = [];
    const drawn = [];
    for (const [i, p] of panels.entries()) {
        const before = checkFields(p);
        if (before.length) {
            problems.push(...before.map((m) => `${name(i)}: ${m}`));
            drawn.push(null);
            continue;
        }
        const { w, h } = rects[i];
        const out = p.kind === "diagram" ? await drawDiagram(p, w, h, base) : drawChart(p, w, h, base, spec.maxTicks);
        problems.push(...out.problems.map((m) => `${name(i)}: ${m}`));
        if (!out.problems.length && darkShare(out.canvas) < BLANK_RATIO)
            problems.push(`${name(i)}: it is blank: nothing would show`);
        drawn.push(out.problems.length ? null : out.canvas);
    }
    for (let i = 0; i < drawn.length; i++) {
        for (let j = i + 1; j < drawn.length; j++) {
            if (!drawn[i] || !drawn[j])
                continue;
            if (JSON.stringify(panels[i]) === JSON.stringify(panels[j]) || changedShare(drawn[i], drawn[j]) < SAME_RATIO)
                problems.push(`Image ${i + 1} and Image ${j + 1} look the same: every image must differ, so that only one answers the question`);
        }
    }
    if (problems.length)
        throw new UserFacingError(`Nothing drawn. Fix these first:\n${problems.map((p) => `- ${p}`).join("\n")}`);
    const { canvas, g } = blankCanvas(spec.width, spec.height);
    rects.forEach((r, i) => {
        if (r.cell) {
            g.strokeStyle = "#888888";
            g.lineWidth = 2;
            g.strokeRect(r.cell.x + 1, r.cell.y + 1, r.cell.w - 2, r.cell.h - 2);
            g.fillStyle = "black";
            g.font = font(base + 8, true);
            g.textAlign = "left";
            g.textBaseline = "alphabetic";
            g.fillText(`Image ${i + 1}`, r.cell.x + 20, r.cell.y + 46);
        }
        g.drawImage(drawn[i], r.x, r.y);
    });
    const png = await canvas.encode("png");
    const shrink = Math.min(1, PREVIEW_WIDTH / spec.width);
    const small = createCanvas(Math.round(spec.width * shrink), Math.round(spec.height * shrink));
    small.getContext("2d").drawImage(canvas, 0, 0, small.width, small.height);
    const checks = [
        layout === "four" ? "4 pictures, labelled Image 1 to Image 4 by the tool" : "1 picture",
        "none blank",
        ...(layout === "four" ? ["no two alike"] : []),
        "every value inside its axes",
        `text at least ${base} px high and not overlapping`,
    ];
    return { png, preview: await small.encode("png"), width: spec.width, height: spec.height, checks };
}
