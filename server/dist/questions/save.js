import { UserFacingError } from "../errors.js";
/** Backend limits for one POST /api/questions/import (questions.py MAX_IMPORT, MAX_PASSAGES); bytes keep a margin under 5 MB. */
export const IMPORT_LIMITS = { maxQuestions: 200, maxPassages: 50, maxBytes: 4_000_000 };
export const keyOf = (row, i) => row.key === undefined || row.key === null || row.key === "" ? `q${i + 1}` : String(row.key);
/** Every picture link must point into this project's storage (backend oe_marking.picture_allowed). */
export function pictureProblems(value, supabaseUrl, where) {
    const allowed = `${supabaseUrl}/storage/v1/object/`;
    const out = [];
    const check = (url, path) => {
        if (url === undefined || url === null || url === "")
            return;
        if (typeof url !== "string" || !url.startsWith(allowed))
            out.push(`${path}: picture links must come from crop_pdf_picture or draw_picture (got ${String(url).slice(0, 80)})`);
    };
    const walk = (node, path) => {
        if (Array.isArray(node)) {
            node.forEach((n, i) => walk(n, `${path}[${i}]`));
            return;
        }
        if (!node || typeof node !== "object")
            return;
        for (const [k, v] of Object.entries(node)) {
            if (k === "image_url" || k === "image" || k === "base_image" || k === "url")
                check(v, `${path}.${k}`);
            else if (k === "scheme_images" && Array.isArray(v))
                v.forEach((u, i) => check(u, `${path}.${k}[${i}]`));
            else
                walk(v, `${path}.${k}`);
        }
    };
    walk(value, where);
    return out;
}
/**
 * Splits rows into requests within the backend limits. A passage travels with all of its
 * questions in one request (the backend refuses a passage without questions).
 */
export function groupRows(rows, passages, limits = IMPORT_LIMITS) {
    const keyed = rows.map((row, i) => ({ row: { ...row, key: keyOf(row, i) }, key: keyOf(row, i) }));
    const seen = new Set();
    const dupes = new Set();
    for (const { key } of keyed)
        (seen.has(key) ? dupes : seen).add(key);
    if (dupes.size)
        throw new UserFacingError(`These question keys are used more than once: ${[...dupes].slice(0, 20).join(", ")}. Give every question its own key.`);
    const byPassage = new Map();
    const passageKeys = new Set();
    for (const p of passages) {
        if (passageKeys.has(p.key))
            throw new UserFacingError(`Passage ${p.key} appears twice. Give each passage its own key.`);
        passageKeys.add(p.key);
        byPassage.set(p.key, []);
    }
    const plain = [];
    for (const item of keyed) {
        const pk = item.row.passage_key;
        if (pk === undefined || pk === null || pk === "")
            plain.push(item);
        else if (!byPassage.has(String(pk)))
            throw new UserFacingError(`Question ${item.key} uses passage ${String(pk)}, which is not in passages.`);
        else
            byPassage.get(String(pk)).push(item);
    }
    const unused = passages.filter((p) => !byPassage.get(p.key).length).map((p) => p.key);
    if (unused.length)
        throw new UserFacingError(`These passages have no questions: ${unused.join(", ")}. Remove them or add their questions.`);
    const size = (v) => Buffer.byteLength(JSON.stringify(v), "utf8");
    const units = [
        ...passages.map((p) => ({ items: byPassage.get(p.key), passage: p, size: size(p) + size(byPassage.get(p.key).map((x) => x.row)) })),
        ...plain.map((item) => ({ items: [item], passage: null, size: size(item.row) })),
    ];
    const groups = [];
    let current = { rows: [], keys: [], passages: [] };
    let bytes = 0;
    for (const unit of units) {
        if (unit.items.length > limits.maxQuestions || unit.size > limits.maxBytes) {
            throw new UserFacingError(`Passage ${unit.passage?.key ?? ""} has too many questions for one save (max ${limits.maxQuestions}). Split it into two passages.`);
        }
        const full = current.rows.length + unit.items.length > limits.maxQuestions ||
            current.passages.length + (unit.passage ? 1 : 0) > limits.maxPassages ||
            bytes + unit.size > limits.maxBytes;
        if (current.rows.length && full) {
            groups.push(current);
            current = { rows: [], keys: [], passages: [] };
            bytes = 0;
        }
        if (unit.passage)
            current.passages.push(unit.passage);
        for (const item of unit.items) {
            current.rows.push(item.row);
            current.keys.push(item.key);
        }
        bytes += unit.size;
    }
    if (current.rows.length)
        groups.push(current);
    return groups;
}
const MAX_LINES = 120;
function problemLines(problems, keys) {
    const lines = [];
    for (const p of problems) {
        const who = p.index !== null && p.index !== undefined ? (keys[p.index] ?? `#${p.index + 1}`) : `passage ${p.label ?? "?"}`;
        for (const e of p.errors.length ? p.errors : [{ error: "refused", code: null, path: null }]) {
            lines.push(`- ${who}${e.code && e.code !== "invalid" ? ` (${e.code})` : ""}: ${e.error}`);
        }
    }
    return lines;
}
/** One report for the AI across every request: what was saved, and what to fix and save again. */
export function importReport(results, total) {
    const saved = results.filter((r) => r.outcome.ok);
    const failed = results.filter((r) => !r.outcome.ok);
    const savedCount = saved.reduce((n, r) => n + r.group.rows.length, 0);
    const updated = saved.reduce((n, r) => n + (r.outcome.ok ? r.outcome.saved.filter((s) => !s.created).length : 0), 0);
    const out = [`Saved ${savedCount} of ${total} questions as drafts${updated ? ` (${updated} updated an earlier draft)` : ""}.`];
    const warnings = saved.flatMap((r) => (r.outcome.ok ? r.outcome.warnings : []));
    if (warnings.length)
        out.push("", "Warnings:", ...warnings.slice(0, 30).map((w) => `- ${w}`));
    if (failed.length) {
        const lines = [];
        out.push("", `Not saved: ${total - savedCount} questions. Each group is saved all or nothing, so fix the problems below and call save_questions again with only these questions:`);
        for (const r of failed) {
            out.push(`- Keys: ${compactKeys(r.group.keys)}${!r.outcome.ok && r.outcome.message ? ` — ${r.outcome.message}` : ""}`);
            if (!r.outcome.ok)
                lines.push(...problemLines(r.outcome.problems, r.group.keys));
        }
        if (lines.length)
            out.push("", "Problems:", ...lines.slice(0, MAX_LINES));
        if (lines.length > MAX_LINES)
            out.push(`- …and ${lines.length - MAX_LINES} more`);
    }
    return { text: out.join("\n"), failed: total - savedCount };
}
/** "q1–q200" for a run of numbered keys, else the first few keys. */
export function compactKeys(keys) {
    const nums = keys.map((k) => /^q(\d+)$/.exec(k)?.[1]).map(Number);
    if (keys.length > 2 && nums.every((n, i) => !Number.isNaN(n) && (i === 0 || n === nums[i - 1] + 1)))
        return `${keys[0]}–${keys.at(-1)}`;
    return keys.length > 30 ? `${keys.slice(0, 30).join(", ")} …and ${keys.length - 30} more` : keys.join(", ");
}
/** Removes ids so every tree is created new; a passage is linked through `passage`, not paragraph_id. */
export function freshTree(node) {
    if (Array.isArray(node))
        return node.map(freshTree);
    if (!node || typeof node !== "object")
        return node;
    const out = {};
    for (const [k, v] of Object.entries(node)) {
        if (k === "id" || k === "paragraph_id")
            continue;
        out[k] = k === "parts" ? freshTree(v) : v;
    }
    return out;
}
