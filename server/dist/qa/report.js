import { homedir } from "node:os";
import { join } from "node:path";
import { stageOf } from "./audit.js";
import { writeVerifiedXlsx } from "./xlsx.js";
/** One read-only Excel sheet with only questions that have one or more verified findings. */
const safeName = (text) => String(text ?? "course").replace(/[\\/:*?"<>|\u0000-\u001F]+/g, "-").replace(/\s+/g, " ").trim().slice(0, 80) || "course";
export function defaultFolder(courseName) {
    return join(homedir(), "Documents", "Rigorup QA", safeName(courseName));
}
export const reportFileName = (audit) => `${safeName(audit.course_name)} - QA report - ${audit.code}.xlsx`;
const CATEGORY_NAMES = {
    "Wrong Board / Curriculum": "Course mismatch",
    "Wrong Qualification / Grade / Academic Level": "Course mismatch",
    "Wrong Tier / Pathway": "Course mismatch",
    "Wrong Subject": "Course mismatch",
    "Out of Syllabus": "Syllabus misalignment",
    "Incorrect Module / Sub-module / Topic Tagging": "Incorrect mapping",
    "Conceptual / Factual Error": "Incorrect answer",
    "Incorrect Answer": "Incorrect answer",
    "Incorrect Solution / Explanation": "Explanation errors",
    "Ambiguous / Incomplete Question": "Ambiguous questions",
    "Invalid MCQ Structure": "Option errors",
    "Duplicate Question": "Duplicate questions",
    "Repeated Question Template": "Duplicate questions",
    "Missing Content": "Incomplete questions",
    "Difficulty Level Mismatch": "Difficulty mismatch",
    "Grammar / Spelling / Language": "Grammar errors",
    "Formatting / KaTeX Error": "Formatting errors",
    "Image / Diagram / Table Error": "Image/diagram errors",
};
function displayedCategory(issue) {
    if (issue.category === "Incorrect Module / Sub-module / Topic Tagging" && /^tags:/i.test(issue.issue))
        return "Metadata errors";
    if (issue.category === "Formatting / KaTeX Error" && /katex|latex|math(?:s|ematical)? expression/i.test(issue.issue))
        return "KaTeX/LaTeX errors";
    return CATEGORY_NAMES[issue.category] ?? issue.category;
}
function questionOnlyText(row) {
    const partText = (node, depth = 0) => {
        const lines = [];
        const label = node.label ?? node.part_label;
        const prefix = label ? `(${String(label).replace(/^\(|\)$/g, "")}) ` : "";
        if (depth > 0 || String(node.content ?? "").trim())
            lines.push(`${"  ".repeat(depth)}${prefix}${String(node.content ?? "").trim()}`);
        if (typeof node.image_url === "string" && node.image_url.trim())
            lines.push(`${"  ".repeat(depth)}${prefix}Picture: ${node.image_url.trim()}`);
        for (const part of Array.isArray(node.parts) ? node.parts : [])
            lines.push(...partText(part, depth + 1));
        return lines;
    };
    const lines = row.tree ? partText(row.tree) : [String(row.content ?? "").trim()].filter(Boolean);
    if (typeof row.passage_content === "string" && row.passage_content.trim())
        lines.push(`Passage: ${row.passage_content.trim()}`);
    if (typeof row.image_url === "string" && row.image_url.trim())
        lines.push(`Picture: ${row.image_url.trim()}`);
    return lines.join("\n");
}
function reportReason(item) {
    const finding = item.finding ?? item.history.at(-1)?.finding;
    return (finding?.issues ?? []).map((issue) => [
        `Error type: ${displayedCategory(issue)}`,
        `Reason: ${issue.issue}`,
        issue.evidence ? `Evidence: ${issue.evidence}` : null,
    ].filter(Boolean).join("\n")).join("\n\n");
}
function moduleAndSubModule(row, index) {
    const sub = index.subs.get(row.sub_module_id);
    const module = index.modules.get(row.module_id) ?? index.modules.get(sub?.moduleId);
    return [module?.title, sub?.title].filter(Boolean).join(" > ") || "(no module)";
}
export function buildSheets(audit, index) {
    const flagged = audit.items.filter((it) => it.role === "original" && it.sr).sort((a, b) => a.sr - b.sr);
    const rows = flagged.map((item) => [
        item.sr,
        item.id,
        questionOnlyText(item.row),
        (Array.isArray(item.row.tags_jsonb) ? item.row.tags_jsonb : []).join(", "),
        moduleAndSubModule(item.row, index),
        reportReason(item),
    ]);
    return [
        {
            name: "Error Questions",
            freeze: true,
            filter: true,
            columns: [
                { header: "Sr No.", width: 7 },
                { header: "Question ID", width: 38 },
                { header: "Question (no options)", width: 60 },
                { header: "Tags", width: 26 },
                { header: "Module & Sub-module", width: 38 },
                { header: "Reason of Error", width: 80 },
            ],
            rows,
        },
    ];
}
export function counts(audit) {
    const originals = audit.items.filter((it) => it.role === "original");
    const stages = {};
    for (const it of originals)
        stages[stageOf(it)] = (stages[stageOf(it)] ?? 0) + 1;
    const flagged = originals.filter((it) => it.sr);
    return { originals, stages, flagged };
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
