import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";
/**
 * A small Excel (.xlsx) writer and reader, so the report needs no extra package. Every text cell is an inline
 * string (never a formula, date or number), so a question that starts with "=" or holds "0610/22" stays text.
 * The reader opens what the writer wrote, so the report is read back and compared before it is shown as written.
 */
export const MAX_CELL = 32_767;
const xml = (s) => String(s)
    // Characters XML 1.0 does not allow.
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
const unxml = (s) => s.replace(/&quot;/g, '"').replace(/&gt;/g, ">").replace(/&lt;/g, "<").replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d))).replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&amp;/g, "&");
/** "A", "B", ... "Z", "AA" for a column number from 0. */
export function columnName(i) {
    let n = i + 1;
    let out = "";
    while (n > 0) {
        const r = (n - 1) % 26;
        out = String.fromCharCode(65 + r) + out;
        n = Math.floor((n - 1) / 26);
    }
    return out;
}
/** The text a cell can hold, and whether it had to be cut (Excel holds at most 32,767 characters a cell). */
export function cellText(value) {
    const text = String(value ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "");
    if (text.length <= MAX_CELL)
        return { text, cut: false };
    const note = `\n… (cut: ${text.length - MAX_CELL + 200} more characters; open the question in Rigorup to see all of it)`;
    return { text: text.slice(0, MAX_CELL - note.length) + note, cut: true };
}
function sheetXml(sheet) {
    const cols = sheet.columns.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c.width ?? 14}" customWidth="1"/>`).join("");
    const rows = [];
    const all = [sheet.columns.map((c) => c.header), ...sheet.rows];
    all.forEach((row, r) => {
        const cells = row.map((value, c) => {
            const ref = `${columnName(c)}${r + 1}`;
            if (r === 0)
                return `<c r="${ref}" t="inlineStr" s="1"><is><t xml:space="preserve">${xml(value)}</t></is></c>`;
            if (typeof value === "number" && Number.isFinite(value))
                return `<c r="${ref}" s="3"><v>${value}</v></c>`;
            return `<c r="${ref}" t="inlineStr" s="2"><is><t xml:space="preserve">${xml(cellText(value).text)}</t></is></c>`;
        });
        rows.push(`<row r="${r + 1}">${cells.join("")}</row>`);
    });
    const last = `${columnName(sheet.columns.length - 1)}${all.length}`;
    const pane = sheet.freeze ? `<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews>` : `<sheetViews><sheetView workbookViewId="0"/></sheetViews>`;
    const filter = sheet.filter ? `<autoFilter ref="A1:${last}"/>` : "";
    return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><dimension ref="A1:${last}"/>${pane}<sheetFormatPr defaultRowHeight="15"/><cols>${cols}</cols><sheetData>${rows.join("")}</sheetData>${filter}</worksheet>`;
}
const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFDDE4EE"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
function files(sheets) {
    const out = [];
    out.push(["[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`]);
    out.push(["_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`]);
    const names = sheets
        .map((s, i) => (s.filter ? `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">'${xml(s.name).replace(/'/g, "''")}'!$A$1:$${columnName(s.columns.length - 1)}$${s.rows.length + 1}</definedName>` : ""))
        .join("");
    out.push(["xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s, i) => `<sheet name="${xml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets>${names ? `<definedNames>${names}</definedNames>` : ""}</workbook>`]);
    out.push(["xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`]);
    out.push(["xl/styles.xml", STYLES]);
    sheets.forEach((s, i) => out.push([`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s)]));
    return out;
}
/** A zip archive of the given [name, text] entries, deflated. */
function zip(entries) {
    const locals = [];
    const centrals = [];
    let offset = 0;
    for (const [name, text] of entries) {
        const data = Buffer.from(text, "utf8");
        const packed = deflateRawSync(data, { level: 6 });
        const nameBytes = Buffer.from(name, "utf8");
        const crc = crc32(data) >>> 0;
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(0x0800, 6);
        local.writeUInt16LE(8, 8);
        local.writeUInt16LE(0, 10);
        local.writeUInt16LE(0x21, 12);
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(packed.length, 18);
        local.writeUInt32LE(data.length, 22);
        local.writeUInt16LE(nameBytes.length, 26);
        local.writeUInt16LE(0, 28);
        locals.push(local, nameBytes, packed);
        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(0x0800, 8);
        central.writeUInt16LE(8, 10);
        central.writeUInt16LE(0, 12);
        central.writeUInt16LE(0x21, 14);
        central.writeUInt32LE(crc, 16);
        central.writeUInt32LE(packed.length, 20);
        central.writeUInt32LE(data.length, 24);
        central.writeUInt16LE(nameBytes.length, 28);
        central.writeUInt32LE(offset, 42);
        centrals.push(central, nameBytes);
        offset += 30 + nameBytes.length + packed.length;
    }
    const centralSize = centrals.reduce((n, b) => n + b.length, 0);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(centralSize, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, ...centrals, end]);
}
function unzip(buffer) {
    const out = new Map();
    let end = buffer.length - 22;
    while (end >= 0 && buffer.readUInt32LE(end) !== 0x06054b50)
        end -= 1;
    if (end < 0)
        throw new Error("not a zip file");
    const count = buffer.readUInt16LE(end + 10);
    let at = buffer.readUInt32LE(end + 16);
    for (let i = 0; i < count; i++) {
        if (buffer.readUInt32LE(at) !== 0x02014b50)
            throw new Error("broken zip directory");
        const method = buffer.readUInt16LE(at + 10);
        const size = buffer.readUInt32LE(at + 20);
        const nameLength = buffer.readUInt16LE(at + 28);
        const extra = buffer.readUInt16LE(at + 30);
        const comment = buffer.readUInt16LE(at + 32);
        const local = buffer.readUInt32LE(at + 42);
        const name = buffer.subarray(at + 46, at + 46 + nameLength).toString("utf8");
        const localName = buffer.readUInt16LE(local + 26);
        const localExtra = buffer.readUInt16LE(local + 28);
        const start = local + 30 + localName + localExtra;
        const raw = buffer.subarray(start, start + size);
        out.set(name, (method === 8 ? inflateRawSync(raw) : raw).toString("utf8"));
        at += 46 + nameLength + extra + comment;
    }
    return out;
}
/** Writes the workbook (to a temporary name first, so a half-written file never replaces a good one). */
export async function writeXlsx(path, sheets) {
    await mkdir(dirname(path), { recursive: true });
    const temp = `${path}.${process.pid}.tmp`;
    await writeFile(temp, zip(files(sheets)));
    await rename(temp, path);
}
/** The workbook's sheets as {name, rows} with every cell as text or a number, header row first. */
export async function readXlsx(path) {
    const parts = unzip(await readFile(path));
    const workbook = parts.get("xl/workbook.xml") ?? "";
    const names = [...workbook.matchAll(/<sheet name="([^"]*)"/g)].map((m) => unxml(m[1]));
    return names.map((name, i) => {
        const sheet = parts.get(`xl/worksheets/sheet${i + 1}.xml`) ?? "";
        const rows = [...sheet.matchAll(/<row r="(\d+)">(.*?)<\/row>/gs)].map((m) => [...m[2].matchAll(/<c r="([A-Z]+)\d+"([^>]*)>(.*?)<\/c>/gs)].map((c) => {
            if (/t="inlineStr"/.test(c[2]))
                return unxml(/<t[^>]*>(.*?)<\/t>/s.exec(c[3])?.[1] ?? "");
            const v = /<v>(.*?)<\/v>/s.exec(c[3])?.[1];
            return v === undefined ? "" : Number(v);
        }));
        return { name, rows };
    });
}
/**
 * Writes the workbook, reads it back and compares every cell. Returns the cells that had to be cut.
 * Throws when what was read back is not what was meant to be written.
 */
export async function writeVerifiedXlsx(path, sheets) {
    await writeXlsx(path, sheets);
    const back = await readXlsx(path);
    if (back.length !== sheets.length)
        throw new Error(`the report has ${back.length} sheets instead of ${sheets.length}`);
    const cut = [];
    sheets.forEach((sheet, s) => {
        const want = [sheet.columns.map((c) => c.header), ...sheet.rows];
        const got = back[s].rows;
        if (back[s].name !== sheet.name || got.length !== want.length)
            throw new Error(`sheet "${sheet.name}" has ${got.length} rows instead of ${want.length}`);
        want.forEach((row, r) => {
            if (got[r].length !== row.length)
                throw new Error(`sheet "${sheet.name}" row ${r + 1} has ${got[r].length} cells instead of ${row.length}`);
            row.forEach((value, c) => {
                const expected = r === 0 ? String(value) : typeof value === "number" && Number.isFinite(value) ? value : cellText(value).text;
                const clean = typeof expected === "string" ? expected.replace(/\r\n?/g, "\n") : expected;
                const actual = typeof got[r][c] === "string" ? got[r][c].replace(/\r\n?/g, "\n") : got[r][c];
                if (actual !== clean)
                    throw new Error(`sheet "${sheet.name}" cell ${columnName(c)}${r + 1} was not written as meant`);
                if (r > 0 && typeof value === "string" && cellText(value).cut)
                    cut.push(`${sheet.name}!${columnName(c)}${r + 1}`);
            });
        });
    });
    return { cut };
}
