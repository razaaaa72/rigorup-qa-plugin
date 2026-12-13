import { homedir } from "node:os";
import { join } from "node:path";
import { actionText, decisionText, fullQuestionText, reasonText, stageOf } from "./audit.js";
import { pathOf } from "./checks.js";
import { writeVerifiedXlsx } from "./xlsx.js";
/**
 * The Excel report the reviewer works from: one row per question with a problem ("Flagged Questions", in the team's
 * columns, plus what to do, the reviewer's decision and what came of it), the replacement drafts, every question the
 * audit checked (so nothing can be missed), and a summary.
 */
const SEVERITY_RANK = { critical: 0, major: 1, minor: 2 };
const safeName = (text) => String(text ?? "course").replace(/[\\/:*?"<>|\u0000-\u001F]+/g, "-").replace(/\s+/g, " ").trim().slice(0, 80) || "course";
export function defaultFolder(courseName) {
    return join(homedir(), "Documents", "Rigorup QA", safeName(courseName));
}
export const reportFileName = (audit) => `${safeName(audit.course_name)} - QA report - ${audit.code}.xlsx`;
/** The finding a report row shows: the one being decided now, else the last one acted on. */
function shownFinding(item) {
    return item.finding ?? item.history.at(-1)?.finding ?? null;
}
const worst = (finding) => (finding?.issues ?? []).map((i) => i.severity).sort((a, b) => SEVERITY_RANK[a] - SEVERITY_RANK[b])[0] ?? "";
const cap = (s) => (s ? `${s[0].toUpperCase()}${s.slice(1)}` : "");
function outcomeText(item) {
    const stage = stageOf(item);
    if (item.outcome)
        return item.outcome;
    if (stage === "flagged" && !item.decision)
        return "Waiting for the reviewer's decision.";
    return "";
}
export function buildSheets(audit, index) {
    const flagged = audit.items.filter((it) => it.role === "original" && it.sr).sort((a, b) => a.sr - b.sr);
    const rows = flagged.map((item) => {
        const finding = shownFinding(item);
        const view = { ...item, finding };
        return [
            item.sr,
            `Q${item.number}`,
            item.id,
            fullQuestionText(item.row),
            (Array.isArray(item.row.tags_jsonb) ? item.row.tags_jsonb : []).join(", "),
            pathOf(item.row, index),
            item.row.difficulty ?? "",
            item.row.status ?? "",
            reasonText(view),
            cap(worst(finding)),
            actionText(view, index),
            decisionText(view),
            outcomeText(item),
        ];
    });
    const replacements = audit.items
        .filter((it) => it.role === "replacement")
        .map((item) => {
        const parent = audit.items[item.replaces - 1];
        const stage = stageOf(item);
        return [
            parent?.sr ?? "",
            `Q${item.number}`,
            parent?.id ?? "",
            item.id,
            fullQuestionText(item.row),
            String(item.row.explanation ?? ""),
            (Array.isArray(item.row.tags_jsonb) ? item.row.tags_jsonb : []).join(", "),
            pathOf(item.row, index),
            item.row.difficulty ?? "",
            item.point ?? "",
            !item.active ? "Deleted (failed the check)" : stage === "clean" ? "Checked: no problems" : stage === "flagged" ? `Problems found:\n${reasonText(item)}` : "Not checked yet",
            item.row.status ?? "",
            item.outcome ?? "",
        ];
    });
    const all = audit.items
        .filter((it) => it.role === "original")
        .map((item) => {
        const stage = stageOf(item);
        const b = item.blind;
        const blind = !b ? "" : b.verdict === "agree" ? "Matches the key" : b.verdict === "disagree" ? "Differed from the key" : b.verdict === "unclear" ? "Unclear" : "Written answer given";
        const point = item.confirm?.syllabus_point ?? item.check?.syllabus_point ?? "";
        const result = stage === "clean" ? (item.sr ? "Put right: no problems now" : "No problems") : stage === "flagged" ? "Has problems" : stage === "inactive" ? "Not in Rigorup any more" : "Not checked yet";
        return [item.number, item.id, { mcq: "MCQ", multi: "Multi-select", written: "Written", tree: "With parts" }[item.kind] ?? item.kind, pathOf(item.row, index), item.row.difficulty ?? "", item.row.status ?? "", blind, point, result, item.sr ?? "", item.outcome ?? ""];
    });
    const summary = summaryRows(audit, flagged);
    return [
        {
            name: "Flagged Questions",
            freeze: true,
            filter: true,
            columns: [
                { header: "Sr No", width: 7 },
                { header: "Q No", width: 7 },
                { header: "Question ID", width: 38 },
                { header: "Full Question", width: 60 },
                { header: "Tags", width: 26 },
                { header: "Module", width: 34 },
                { header: "Difficulty", width: 10 },
                { header: "Status", width: 11 },
                { header: "Reason of Error", width: 70 },
                { header: "Severity", width: 10 },
                { header: "Recommended Action", width: 50 },
                { header: "Decision", width: 22 },
                { header: "Outcome", width: 40 },
            ],
            rows,
        },
        {
            name: "Replacements",
            freeze: true,
            filter: true,
            columns: [
                { header: "Sr No", width: 7 },
                { header: "Q No", width: 7 },
                { header: "Old Question ID", width: 38 },
                { header: "New Question ID", width: 38 },
                { header: "New Question", width: 60 },
                { header: "Explanation", width: 60 },
                { header: "Tags", width: 26 },
                { header: "Module", width: 34 },
                { header: "Difficulty", width: 10 },
                { header: "Syllabus point", width: 40 },
                { header: "Check", width: 40 },
                { header: "Status", width: 10 },
                { header: "Outcome", width: 40 },
            ],
            rows: replacements,
        },
        {
            name: "All Questions",
            freeze: true,
            filter: true,
            columns: [
                { header: "Q No", width: 7 },
                { header: "Question ID", width: 38 },
                { header: "Type", width: 12 },
                { header: "Module", width: 40 },
                { header: "Difficulty", width: 10 },
                { header: "Status", width: 11 },
                { header: "Blind answer", width: 20 },
                { header: "Syllabus point", width: 50 },
                { header: "Result", width: 24 },
                { header: "Sr No", width: 7 },
                { header: "Outcome", width: 40 },
            ],
            rows: all,
        },
        { name: "Summary", columns: [{ header: "Item", width: 40 }, { header: "Value", width: 90 }], rows: summary },
    ];
}
export function counts(audit) {
    const originals = audit.items.filter((it) => it.role === "original");
    const stages = {};
    for (const it of originals)
        stages[stageOf(it)] = (stages[stageOf(it)] ?? 0) + 1;
    const flagged = originals.filter((it) => it.sr);
    const decided = { approve: 0, replace: 0, reject: 0, remove: 0, pending: 0 };
    for (const it of flagged) {
        if (!it.finding || stageOf(it) !== "flagged")
            continue;
        if (!it.decision)
            decided.pending += 1;
        else
            decided[it.decision.value] = (decided[it.decision.value] ?? 0) + 1;
    }
    return { originals, stages, flagged, decided };
}
function summaryRows(audit, flagged) {
    const c = counts(audit);
    const byCategory = new Map();
    const bySeverity = new Map();
    const byAction = new Map();
    for (const item of flagged) {
        const f = shownFinding(item);
        for (const i of f?.issues ?? []) {
            byCategory.set(i.category, (byCategory.get(i.category) ?? 0) + 1);
            bySeverity.set(i.severity, (bySeverity.get(i.severity) ?? 0) + 1);
        }
        if (f?.action)
            byAction.set(f.action, (byAction.get(f.action) ?? 0) + 1);
    }
    const checked = c.originals.filter((it) => ["clean", "flagged"].includes(stageOf(it))).length;
    const outcomes = (pattern) => c.originals.filter((it) => pattern.test(it.outcome ?? "")).length;
    const list = (map) => [...map.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k}: ${v}`).join("\n") || "none";
    return [
        ["Course", `${audit.course_name} [${audit.course_id}]`],
        ["Scope", audit.sub_module_title ? `Sub-module ${audit.sub_module_title}` : "Whole course"],
        ["Environment", audit.env ?? ""],
        ["Audit code", audit.code],
        ["Started", audit.created_at],
        ["Report written", new Date().toISOString()],
        ["Syllabus PDF", audit.syllabus_pdf ?? "(none given: the course's official syllabus from the AI's knowledge)"],
        ["Questions in the audit", c.originals.length],
        ["Questions checked (solved blind and checked in full)", `${checked} of ${c.originals.length}`],
        ["Questions with problems", flagged.length],
        ["Problems by category", list(byCategory)],
        ["Problems by severity", list(bySeverity)],
        ["Recommended actions", list(byAction)],
        ["Decisions: approved / replace instead / remove / rejected / pending", `${c.decided.approve} / ${c.decided.replace} / ${c.decided.remove} / ${c.decided.reject} / ${c.decided.pending}`],
        ["Corrected in place and checked again", outcomes(/^Fixed in place and checked again/)],
        ["Replaced (old deleted, new published or kept as draft)", outcomes(/^Replaced by/)],
        ["Removed", outcomes(/^Removed/)],
        ["How it was checked", "Every question was checked in code (structure, answer key, KaTeX rendering as the dashboard renders it, tags, topic ids, exact duplicates), then solved by the AI without its key, then checked in full against the syllabus and the team's 18 error categories, then every problem the AI raised was confirmed again on its own. Every change needs the reviewer's approval."],
    ];
}
/** Writes the report and reads it back. Returns {path, cut}. */
export async function writeReport(audit, index, folder) {
    const dir = folder?.trim() || defaultFolder(audit.course_name);
    const sheets = buildSheets(audit, index);
    const base = join(dir, reportFileName(audit));
    for (let attempt = 0; attempt < 5; attempt++) {
        const path = attempt ? base.replace(/\.xlsx$/, ` (${attempt + 1}).xlsx`) : base;
        try {
            const { cut } = await writeVerifiedXlsx(path, sheets);
            return { path, cut, rows: sheets[0].rows.length };
        }
        catch (error) {
            // A report open in Excel cannot be replaced on Windows: write the next name.
            if (error && typeof error === "object" && ["EBUSY", "EPERM", "EACCES"].includes(error.code) && attempt < 4)
                continue;
            throw error;
        }
    }
    throw new Error("unreachable");
}
