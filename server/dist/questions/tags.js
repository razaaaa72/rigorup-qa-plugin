import { UserFacingError } from "../errors.js";
/**
 * The academic team's tag rules. The server sets every question's tags_jsonb from these rules and
 * ignores tags the AI writes, so a long import cannot forget or misspell one.
 *
 * - Questions written from a resource PDF (source ai_generated): the sub-module name in lowercase and,
 *   when it has several words, also without spaces; plus "table" and "tablebasedquestion" when the question
 *   has a Markdown table, and "image" and "imagebasedquestion" when it has a picture (image_url).
 * - MCQ past papers (paper.kind "mcq"): month, year, paper number, paper code, e.g.
 *   "May/June", "2025", "Paper 2", "0610/22". A specimen paper is a past paper with the month "Specimen",
 *   e.g. "Specimen", "2027", "Paper 2", "0266/02".
 * - Open-ended past papers (paper.kind "open_ended"): the same four, then "openendedquestion".
 * - New MCQs written from a past paper (source ai_generated with paper): the sub-module tags above, then the
 *   paper's four details. Never "openendedquestion": they are multiple-choice, whatever the paper was.
 */
export const OPEN_ENDED_TAG = "openendedquestion";
export const TABLE_TAG = "table";
export const TABLE_BASED_TAG = "tablebasedquestion";
export const IMAGE_TAG = "image";
export const IMAGE_BASED_TAG = "imagebasedquestion";
const MONTHS = new Map([
    ["january", "January"], ["jan", "Jan"],
    ["february", "February"], ["feb", "Feb"],
    ["march", "March"], ["mar", "Mar"],
    ["april", "April"], ["apr", "Apr"],
    ["may", "May"],
    ["june", "June"], ["jun", "Jun"],
    ["july", "July"], ["jul", "Jul"],
    ["august", "August"], ["aug", "Aug"],
    ["september", "September"], ["sep", "Sep"], ["sept", "Sept"],
    ["october", "October"], ["oct", "Oct"],
    ["november", "November"], ["nov", "Nov"],
    ["december", "December"], ["dec", "Dec"],
]);
/** The session tag of a specimen paper, which is tagged like any other past paper. */
export const SPECIMEN = "Specimen";
/** "may/june" -> "May/June"; "specimen" or "Specimen paper" -> "Specimen". Null when a part is not a month. */
function month(value) {
    if (/^\s*specimen(\s+paper)?\s*$/i.test(value))
        return SPECIMEN;
    const parts = value.split("/").map((p) => p.trim().toLowerCase());
    if (!parts.length || parts.length > 2)
        return null;
    const names = parts.map((p) => MONTHS.get(p));
    return names.every(Boolean) ? names.join("/") : null;
}
/** "2", "p2", "paper 2", "Paper 2" -> "Paper 2". */
function paperNumber(value) {
    const m = /^(?:paper\s*|p)?(\d{1,2}[a-z]?)$/i.exec(value.trim());
    return m ? `Paper ${m[1].toUpperCase()}` : null;
}
/** "0610 / 22" -> "0610/22". */
function paperCode(value) {
    const code = value.replace(/\s+/g, "").toUpperCase();
    return /^[A-Z0-9]{3,6}\/[A-Z0-9]{1,3}$/.test(code) ? code : null;
}
/**
 * The past paper's tags in the team format, in the team's order. Throws one error that lists every
 * problem, so the AI can fix them all at once.
 */
export function paperTags(paper) {
    const problems = [];
    const m = month(String(paper.month ?? ""));
    if (!m)
        problems.push(`month "${paper.month}" is not a month or season such as "May/June", or "Specimen" for a specimen paper`);
    const year = String(paper.year ?? "").trim();
    if (!/^(19|20)\d{2}$/.test(year))
        problems.push(`year "${paper.year}" must be four digits, e.g. "2025"`);
    const number = paperNumber(String(paper.paper_number ?? ""));
    if (!number)
        problems.push(`paper_number "${paper.paper_number}" must be like "Paper 2"`);
    const code = paperCode(String(paper.paper_code ?? ""));
    if (!code)
        problems.push(`paper_code "${paper.paper_code}" must be the code with its variant, e.g. "0610/22"`);
    // Cambridge codes: the first digit after the slash is the paper number (0610/22 is Paper 2). A specimen
    // paper has no variant, so its code starts with 0 and the second digit is the paper number (0266/02 is Paper 2).
    const component = code ? /^\d{4}\/(\d)(\d)$/.exec(code) : null;
    const digit = number ? /^Paper (\d)$/.exec(number) : null;
    if (component && digit) {
        const specimenCode = component[1] === "0";
        const coded = specimenCode && m === SPECIMEN ? component[2] : component[1];
        if (coded !== digit[1])
            problems.push(specimenCode && m !== SPECIMEN
                ? `paper_code ${code} has no variant, as on a specimen paper: for a specimen paper send month "Specimen"; for an exam session send the code with its variant, e.g. "0610/22"`
                : `paper_number "${number}" does not match paper_code ${code} (that code is Paper ${coded})`);
    }
    if (problems.length)
        throw new UserFacingError(`Nothing saved. Fix the paper details first:\n${problems.map((p) => `- ${p}`).join("\n")}`);
    const tags = [m, year, number, code];
    if (paper.kind === "open_ended")
        tags.push(OPEN_ENDED_TAG);
    return tags;
}
/** "Air Pollution" -> ["air pollution", "airpollution"]; "Photosynthesis" -> ["photosynthesis"]. */
export function subModuleTags(title) {
    const lower = title.trim().replace(/\s+/g, " ").toLowerCase();
    return [...new Set([lower, lower.replace(/\s+/g, "")])];
}
const SEPARATOR = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;
/** True when the text has a Markdown table: a row starting with | directly above a | --- | line. */
export function hasMarkdownTable(text) {
    const lines = String(text ?? "").split(/\r?\n/);
    return lines.some((line, i) => i > 0 && line.includes("-") && SEPARATOR.test(line) && lines[i - 1].trim().startsWith("|"));
}
/** Tags for a question written from a resource PDF, or from a past paper (then paperDetails are its four details). */
export function generatedTags(row, subModuleTitle, paperDetails = []) {
    const tags = subModuleTags(subModuleTitle);
    if (hasMarkdownTable(row.content))
        tags.push(TABLE_TAG, TABLE_BASED_TAG);
    if (typeof row.image_url === "string" && row.image_url.trim())
        tags.push(IMAGE_TAG, IMAGE_BASED_TAG);
    return [...new Set([...tags, ...paperDetails])];
}
/** The tree with the tags on the question itself and none on its parts. Returns a copy. */
export function withTreeTags(tree, tags) {
    const strip = (node) => {
        const { tags_jsonb: _, ...rest } = node;
        return Array.isArray(rest.parts) ? { ...rest, parts: rest.parts.map((p) => (p && typeof p === "object" ? strip(p) : p)) } : rest;
    };
    return { ...strip(tree), tags_jsonb: tags };
}
