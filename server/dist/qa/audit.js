import { UserFacingError } from "../errors.js";
import { letterAt, optionOrder } from "../questions/review.js";
import { autoFindings, CATEGORIES, DIFFICULTIES, isChoice, kindOf, optionText, pathOf, REPLACE_ONLY, SEVERITIES, teamTags } from "./checks.js";
/**
 * One audit: every question of a course, checked in three steps that cannot be skipped or done out of order.
 * 1. Blind: the AI sees the question as a student does (no key, no explanation, options in a new order under the
 *    letters P, Q, R, S) and answers it. The code compares that answer with the saved key.
 * 2. Full check: the AI then sees everything (key, explanation, tags, sub-module, the code's findings, its own blind
 *    result) and judges the syllabus and every other kind of error. A question it calls fine must name the syllabus
 *    point it tests; a fix must make every finding of the code go away.
 * 3. Confirm: every problem the AI raised is shown again on its own, and the AI keeps or withdraws it with a reason.
 * Findings of the code cannot be withdrawn. What is left is the report, which the reviewer approves.
 */
export const PAGE = 8;
export const OUT_CATEGORIES = new Set(["Wrong Board / Curriculum", "Out of Syllabus", "Wrong Qualification / Grade / Academic Level", "Wrong Tier / Pathway", "Wrong Subject"]);
/** Categories a blind answer that differs from the key can be explained by. */
const ANSWER_CATEGORIES = new Set(["Incorrect Answer", "Ambiguous / Incomplete Question", "Invalid MCQ Structure", "Conceptual / Factual Error", "Missing Content", "Image / Diagram / Table Error", ...OUT_CATEGORIES]);
/** What a fix must change for each kind of problem it puts right. */
const FIX_FIELDS = {
    "Incorrect Answer": ["correct", "options"],
    "Incorrect Solution / Explanation": ["explanation"],
    "Difficulty Level Mismatch": ["difficulty"],
    "Incorrect Module / Sub-module / Topic Tagging": ["sub_module_id", "micro_module_id"],
    "Grammar / Spelling / Language": ["title", "content", "options", "explanation"],
    "Formatting / KaTeX Error": ["title", "content", "options", "explanation"],
    "Conceptual / Factual Error": ["content", "options", "correct", "explanation"],
    "Ambiguous / Incomplete Question": ["content", "options", "correct"],
    "Invalid MCQ Structure": ["options", "correct"],
    "Missing Content": ["content", "options"],
};
const MCQ_ACTIONS = ["fix", "replace", "remove"];
const WRITTEN_ACTIONS = ["fix", "edit", "remove"];
const TREE_ACTIONS = ["edit", "remove"];
/** What can be done with a question: an MCQ is corrected, replaced or removed; a written one is corrected or edited by
 *  hand (its mark scheme) or removed; one with parts is edited by hand or removed. */
export const actionsFor = (item) => (isChoice(item.kind) ? MCQ_ACTIONS : item.kind === "tree" ? TREE_ACTIONS : WRITTEN_ACTIONS);
const LABEL = { mcq: "multiple choice, one answer", multi: "multiple choice, more than one answer", written: "written answer", tree: "question with parts" };
const options = (row) => (Array.isArray(row.answer_options) ? row.answer_options : []);
const keyOf = (row) => [...new Set((Array.isArray(row.correct_answers) ? row.correct_answers : []).map(Number))].sort((a, b) => a - b);
const savedLetter = (i) => String.fromCharCode(65 + i);
/** A new audit item for a question as Rigorup stores it. */
export function newItem(number, row, role = "original", replaces = null) {
    return { number, id: row.id, role, replaces, replacement: null, active: true, row, kind: kindOf(row), auto: [], hints: [], round: 1, blind: null, check: null, confirm: null, sr: null, finding: null, decision: null, outcome: "", history: [] };
}
/** The code's findings for the item, worked out again (after a fix, for instance), keeping a duplicate finding. */
export function refreshAuto(item, index, keep = []) {
    item.kind = kindOf(item.row);
    item.auto = [...autoFindings(item.row, index), ...keep];
}
// ---------------------------------------------------------------------------------------------------------------
// Where an item stands.
/** The AI's issues still standing: all of them, or after the confirm step only the kept ones. */
export function aiIssues(item) {
    const issues = item.check?.issues ?? [];
    if (!item.confirm)
        return issues;
    return item.confirm.keep.map((i) => issues[i - 1]).filter(Boolean);
}
/** Every problem standing: the code's findings, then the AI's. */
export function issuesOf(item) {
    if (!item.check)
        return [];
    return [...item.auto.map((f) => ({ ...f, by: "code" })), ...aiIssues(item).map((f) => ({ ...f, by: "ai" }))];
}
export function stageOf(item) {
    if (!item.active)
        return "inactive";
    if (!item.blind)
        return "blind";
    if (!item.check)
        return "check";
    if ((item.check.issues ?? []).length && !item.confirm)
        return "confirm";
    return issuesOf(item).length ? "flagged" : "clean";
}
/** The action that puts the item right: the AI's, or "fix" when only the code's own fixes (tags, module) are needed. */
export function actionOf(item) {
    const issues = issuesOf(item);
    if (!issues.length)
        return null;
    const ai = item.confirm?.action ?? item.check?.action;
    if (ai)
        return ai;
    if (item.role === "replacement")
        return "rewrite";
    return item.kind === "tree" ? "edit" : "fix";
}
/** The correction to apply, the confirm step's when it gave one. */
export const correctionOf = (item) => item.confirm?.correction ?? item.check?.correction ?? null;
/**
 * Called after a check or a confirmation: when the item's round is finished, records what was found for the report
 * (and gives it a report number the first time), or what came of a fix or a replacement.
 */
export function settle(audit, item) {
    const stage = stageOf(item);
    if (stage !== "flagged" && stage !== "clean")
        return;
    if (stage === "flagged") {
        if (!item.sr && item.role === "original")
            item.sr = (audit.next_sr = (audit.next_sr ?? 0) + 1);
        audit.findings_at = new Date().toISOString();
        const fresh = item.finding?.round !== item.round;
        item.finding = { round: item.round, issues: issuesOf(item), action: actionOf(item), correction: correctionOf(item) };
        if (fresh)
            item.decision = null;
        if (item.role === "replacement") {
            const parent = audit.items[item.replaces - 1];
            item.outcome = "This replacement has problems: write another one with save_replacements.";
            if (parent)
                parent.outcome = `Its replacement Q${item.number} failed the check; another one is needed.`;
        }
        else if (item.round > 1)
            item.outcome = `Checked again after the fix in round ${item.round - 1}: still has problems (see Reason of Error).`;
        return;
    }
    // Clean.
    if (item.role === "replacement") {
        item.outcome = "Checked: no problems found. Waiting for the reviewer to look at the draft.";
        const parent = audit.items[item.replaces - 1];
        if (parent)
            parent.outcome = `Replacement Q${item.number} [${item.id}] is written and checked; waiting for the reviewer.`;
    }
    else if (item.fixed)
        item.outcome = "Fixed in place and checked again: no problems found.";
    else if (item.round > 1 && item.sr)
        item.outcome = "Checked again: no problems found.";
}
// ---------------------------------------------------------------------------------------------------------------
// What the AI sees.
const passageOf = (row) => (typeof row.passage_content === "string" && row.passage_content.trim() ? row.passage_content.trim() : null);
/** A question with parts as text, with (full) or without (blind) its mark schemes, model answers and keys. */
export function treeText(node, full, depth = 0) {
    const lines = [];
    const pad = "  ".repeat(depth);
    const name = node.label ?? node.part_label;
    const label = name ? `(${String(name).replace(/^\(|\)$/g, "")}) ` : "";
    const own = Array.isArray(node.parts) && node.parts.length ? node.own_points : node.points;
    const marks = own != null && Number(own) > 0 ? ` [${own} mark${Number(own) === 1 ? "" : "s"}]` : "";
    if (depth > 0 || node.content)
        lines.push(`${pad}${label}${String(node.content ?? "").trim()}${marks}`);
    const opts = Array.isArray(node.answer_options) ? node.answer_options : [];
    if (opts.length) {
        const key = new Set((Array.isArray(node.correct_answers) ? node.correct_answers : []).map(Number));
        opts.forEach((o, i) => lines.push(`${pad}  ${savedLetter(i)}) ${optionText(o)}${full && key.has(i) ? "   ✓ key" : ""}`));
    }
    if (full) {
        const rubric = node.rubric && typeof node.rubric === "object" ? node.rubric : {};
        const scheme = Array.isArray(rubric.marking_scheme) ? rubric.marking_scheme : Array.isArray(node.marking_scheme) ? node.marking_scheme : [];
        for (const point of scheme)
            lines.push(`${pad}  - mark scheme: ${String(point?.description ?? point?.text ?? JSON.stringify(point)).trim()} (${point?.marks ?? "?"} mark${Number(point?.marks) === 1 ? "" : "s"})`);
        const model = rubric.model_answer ?? node.explanation;
        if (typeof model === "string" && model.trim())
            lines.push(`${pad}  - model answer: ${model.trim()}`);
        const extras = rubric.rubric_extras && typeof rubric.rubric_extras === "object" ? rubric.rubric_extras : {};
        for (const [name, values] of Object.entries(extras))
            if (Array.isArray(values) && values.length)
                lines.push(`${pad}  - ${name.replace(/_/g, " ")}: ${values.map((v) => (typeof v === "string" ? v : JSON.stringify(v))).join("; ")}`);
    }
    for (const part of Array.isArray(node.parts) ? node.parts : [])
        lines.push(...treeText(part, full, depth + 1));
    return lines;
}
/** The question as a student sees it: no key, no explanation, options in the item's own new order. */
export function blindSheet(item, pictureLines) {
    const row = item.row;
    const lines = [`Q${item.number}. ${item.kind === "multi" ? "More than one option is correct: give every correct letter." : item.kind === "mcq" ? "Exactly one option is correct." : item.kind === "tree" ? "Answer every part briefly, as a top student would." : "Write the answer a top student would give, briefly."}`];
    if (item.kind === "tree" && row.tree)
        lines.push(...treeText(row.tree, false));
    else if (String(row.content ?? "").trim())
        lines.push(String(row.content).trim());
    const passage = passageOf(row);
    if (passage)
        lines.push("", `Passage: ${passage}`);
    lines.push(...pictureLines);
    if (isChoice(item.kind)) {
        const opts = options(row);
        const order = optionOrder(`${row.id}:${item.round}`, opts.length);
        lines.push("Options:", ...order.map((saved, k) => `${letterAt(k)}) ${optionText(opts[saved]) || "(empty option)"}`));
    }
    return lines.join("\n");
}
const FIELD_ASK = {
    content: "correction.content",
    options: "correction.options",
    correct: "correction.correct",
    explanation: "correction.explanation",
    title: "correction.title",
    difficulty: "correction.difficulty",
    sub_module: "correction.sub_module_id (and micro_module_id)",
};
/** Everything about the question, for the full check and the confirm step. */
export function fullSheet(item, index, pictureLines) {
    const row = item.row;
    const lines = [
        `Q${item.number} [${row.id}]: ${LABEL[item.kind]}, ${row.status ?? "unknown status"}, difficulty ${row.difficulty ?? "(none)"}.`,
        `Topic: ${pathOf(row, index)}${row.sub_module_id ? ` [sub_module_id ${row.sub_module_id}${row.micro_module_id ? `, micro_module_id ${row.micro_module_id}` : ""}]` : ""}.`,
        `Tags: ${(Array.isArray(row.tags_jsonb) ? row.tags_jsonb : []).map((t) => `"${t}"`).join(", ") || "(none)"}.`,
    ];
    if (item.role === "replacement") {
        const parent = item.replaces;
        lines.push(`This is a new replacement for Q${parent}. It must test the same syllabus point in the same sub-module at the same difficulty, and must not repeat the problems Q${parent} had.`);
    }
    if (row.title)
        lines.push(`Title: ${row.title}`);
    if (item.kind === "tree" && row.tree)
        lines.push("Question:", ...treeText(row.tree, true));
    else
        lines.push(`Question: ${String(row.content ?? "").trim() || "(no text)"}`);
    const passage = passageOf(row);
    if (passage)
        lines.push(`Passage: ${passage}`);
    lines.push(...pictureLines);
    if (isChoice(item.kind)) {
        const key = new Set(keyOf(row));
        lines.push("Options in saved order (A, B, C, D are the saved positions; use these letters in correction.correct):");
        options(row).forEach((o, i) => lines.push(`${savedLetter(i)}) ${optionText(o) || "(empty option)"}${key.has(i) ? "   ✓ answer key" : ""}`));
    }
    if (item.kind === "written") {
        const scheme = Array.isArray(row.marking_scheme) ? row.marking_scheme : [];
        for (const point of scheme)
            lines.push(`- mark scheme: ${String(point?.description ?? point?.text ?? JSON.stringify(point)).trim()} (${point?.marks ?? "?"} marks)`);
    }
    lines.push(`Explanation: ${String(row.explanation ?? "").trim() || "(none)"}`);
    if (item.blind)
        lines.push(`Your blind answer: ${blindLine(item)}`);
    if (item.auto.length) {
        lines.push("Found in code (objective, cannot be withdrawn):");
        item.auto.forEach((f, i) => lines.push(`  C${i + 1}. ${f.category} | ${f.severity}: ${f.issue}.${f.fix === "ai" ? ` Give ${FIELD_ASK[f.field] ?? "the corrected value"} with action "fix", or action "replace".` : f.fix === "replace" ? ' Needs action "replace".' : f.fix === "manual" ? ' Needs action "edit".' : " The plugin fixes this itself."}`));
    }
    for (const hint of item.hints)
        lines.push(`Hint (judge it yourself): ${hint}.`);
    return lines.join("\n");
}
function blindLine(item) {
    const b = item.blind;
    if (!b)
        return "(none)";
    if (b.verdict === "unclear")
        return `unclear${b.note ? ` (${b.note})` : ""}. The key is ${b.keyText}. Explain why in key_note, or raise the issue.`;
    if (b.verdict === "agree")
        return `${b.chosenText}: it matches the answer key.`;
    if (b.verdict === "disagree")
        return `${b.chosenText}: it DIFFERS from the answer key ${b.keyText}. Raise the issue, or say in key_note why the key is right and your blind answer was wrong.`;
    return `"${b.answer}"${b.note ? ` (${b.note})` : ""}. Compare it with the mark scheme and model answer.`;
}
// ---------------------------------------------------------------------------------------------------------------
// Answers and checks.
/** Records a blind answer and compares it with the key. Throws a UserFacingError for an answer that cannot be read. */
export function recordBlind(item, answer) {
    const choice = String(answer.choice ?? "").trim();
    const note = String(answer.note ?? "").trim().slice(0, 1000);
    if (!isChoice(item.kind)) {
        const text = String(answer.answer ?? answer.choice ?? "").trim();
        if (!text)
            throw new UserFacingError(`Q${item.number}: give your answer in "answer" (a written answer, briefly), or "unclear".`);
        item.blind = { verdict: /^unclear$/i.test(text) ? "unclear" : "written", answer: text.slice(0, 4000), note, at: new Date().toISOString() };
        return;
    }
    const opts = options(item.row);
    const order = optionOrder(`${item.row.id}:${item.round}`, opts.length);
    const key = keyOf(item.row);
    const toText = (positions) => `${positions.map((p) => letterAt(order.indexOf(p))).sort().join(", ")} = saved ${positions.map(savedLetter).join(", ")} (${positions.map((p) => `"${optionText(opts[p]).slice(0, 120)}"`).join(", ")})`;
    const keyText = key.every((k) => k >= 0 && k < opts.length) && key.length ? toText(key) : "(no valid key)";
    if (/^unclear$/i.test(choice)) {
        if (!note)
            throw new UserFacingError(`Q${item.number}: say in note why it is unclear.`);
        item.blind = { verdict: "unclear", note, keyText, at: new Date().toISOString() };
        return;
    }
    const letters = choice.toUpperCase().split(/[\s,;/]+/).filter(Boolean);
    const shown = order.map((_, k) => letterAt(k));
    const wrong = letters.filter((l) => !shown.includes(l));
    if (!letters.length || wrong.length)
        throw new UserFacingError(`Q${item.number}: "${choice}" is not one of its option letters (${shown.join(", ")}). Send the letter you chose, every correct letter for a multi-select question, or "unclear" with a note.`);
    const chosen = [...new Set(letters.map((l) => order[shown.indexOf(l)]))].sort((a, b) => a - b);
    const agree = chosen.length === key.length && chosen.every((p, i) => p === key[i]);
    item.blind = { verdict: agree ? "agree" : "disagree", chosen, chosenText: toText(chosen), keyText, note, at: new Date().toISOString() };
}
const lettersToPositions = (text, count) => {
    const letters = String(text ?? "").toUpperCase().split(/[\s,;/]+/).filter(Boolean);
    const positions = letters.map((l) => l.charCodeAt(0) - 65);
    if (!letters.length || letters.some((l) => !/^[A-Z]$/.test(l)) || positions.some((p) => p < 0 || p >= count))
        return null;
    return [...new Set(positions)].sort((a, b) => a - b);
};
/**
 * The question with the correction applied: the fields given replaced, the module set from the sub-module, and the
 * tags recomputed by the team's rules. Throws a UserFacingError naming every field that is not acceptable.
 */
export function applyCorrection(item, correction, index) {
    const row = { ...item.row };
    const c = correction ?? {};
    const problems = [];
    if (c.title !== undefined)
        row.title = String(c.title).trim();
    if (c.content !== undefined)
        row.content = String(c.content);
    if (c.explanation !== undefined)
        row.explanation = String(c.explanation);
    if (c.options !== undefined) {
        if (!Array.isArray(c.options) || c.options.some((o) => typeof o !== "string" || !o.trim()))
            problems.push("correction.options must be a list of non-empty texts, in A, B, C, D order");
        else
            row.answer_options = c.options.map((text, i) => ({ ...(options(item.row)[i] && typeof options(item.row)[i] === "object" ? options(item.row)[i] : {}), text: text.trim() }));
    }
    if (c.correct !== undefined) {
        const positions = lettersToPositions(c.correct, options(row).length);
        if (!positions)
            problems.push(`correction.correct must be option letters among ${options(row).map((_, i) => savedLetter(i)).join(", ")} (saved order), e.g. "B"`);
        else
            row.correct_answers = positions;
    }
    if (c.difficulty !== undefined) {
        if (!DIFFICULTIES.includes(c.difficulty))
            problems.push('correction.difficulty must be "easy", "medium" or "hard"');
        else
            row.difficulty = c.difficulty;
    }
    if (c.sub_module_id !== undefined) {
        const sub = index.subs.get(c.sub_module_id);
        if (!sub)
            problems.push("correction.sub_module_id is not a sub-module of this course (get_course_tree lists them)");
        else {
            row.sub_module_id = sub.id;
            row.micro_module_id = c.micro_module_id ?? (c.sub_module_id === item.row.sub_module_id ? row.micro_module_id : null);
        }
    }
    else if (c.micro_module_id !== undefined)
        row.micro_module_id = c.micro_module_id;
    if (row.micro_module_id && index.micros.get(row.micro_module_id)?.subId !== row.sub_module_id)
        problems.push("correction.micro_module_id is not a micro-module of the question's sub-module (or send null for none)");
    if (problems.length)
        throw new UserFacingError(problems.join("; "));
    const sub = index.subs.get(row.sub_module_id);
    if (sub)
        row.module_id = sub.moduleId;
    row.tags_jsonb = teamTags(row, index);
    return row;
}
/** The fields a correction changes compared with the question as saved. */
export function changedFields(before, after) {
    const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
    const fields = [];
    if (!same(before.title, after.title))
        fields.push("title");
    if (!same(before.content, after.content))
        fields.push("content");
    if (!same(options(before).map(optionText), options(after).map(optionText)))
        fields.push("options");
    if (!same(keyOf(before), keyOf(after)))
        fields.push("correct");
    if (!same(before.explanation, after.explanation))
        fields.push("explanation");
    if (!same(before.difficulty, after.difficulty))
        fields.push("difficulty");
    if (!same(before.sub_module_id, after.sub_module_id))
        fields.push("sub_module_id");
    if (!same(before.micro_module_id ?? null, after.micro_module_id ?? null))
        fields.push("micro_module_id");
    if (!same(before.module_id, after.module_id))
        fields.push("module_id");
    if (!same(before.tags_jsonb, after.tags_jsonb))
        fields.push("tags");
    return fields;
}
/** How long a text is, to refuse an empty or token reason. */
const chars = (s) => String(s ?? "").trim().length;
/**
 * Checks one full-check (or, with confirm, one confirmation) and returns what to store, or throws a UserFacingError
 * with every reason it cannot be accepted.
 */
export function validateCheck(item, check, index) {
    const problems = [];
    const issues = (check.issues ?? []).map((i) => ({
        category: String(i.category ?? "").trim(),
        severity: String(i.severity ?? "").trim().toLowerCase(),
        issue: String(i.issue ?? "").trim().slice(0, 3000),
        evidence: String(i.evidence ?? "").trim().slice(0, 3000),
        correction_text: String(i.correction_text ?? "").trim().slice(0, 3000),
    }));
    issues.forEach((i, n) => {
        if (!CATEGORIES.includes(i.category))
            problems.push(`issue ${n + 1}: category must be one of: ${CATEGORIES.join("; ")}`);
        if (!SEVERITIES.includes(i.severity))
            problems.push(`issue ${n + 1}: severity must be "critical", "major" or "minor"`);
        if (chars(i.issue) < 10)
            problems.push(`issue ${n + 1}: say exactly what is wrong in issue`);
        if (chars(i.evidence) < 10)
            problems.push(`issue ${n + 1}: give the evidence (your working, the syllabus section, the duplicate's id, the exact wrong text) in evidence`);
    });
    const syllabus = check.syllabus;
    const point = String(check.syllabus_point ?? "").trim().slice(0, 600);
    if (syllabus !== "in" && syllabus !== "out")
        problems.push('syllabus must be "in" or "out"');
    const outIssue = issues.some((i) => OUT_CATEGORIES.has(i.category));
    if (syllabus === "in" && chars(point) < 8)
        problems.push("syllabus_point: quote the syllabus statement this question tests (with its section number when the syllabus PDF has one)");
    if (syllabus === "out" && !outIssue)
        problems.push('syllabus "out" needs an issue of category "Out of Syllabus" (or Wrong Board / Curriculum, Wrong Qualification / Grade / Academic Level, Wrong Tier / Pathway, Wrong Subject) that names what is beyond the syllabus');
    if (syllabus === "in" && outIssue)
        problems.push('an out-of-syllabus issue contradicts syllabus "in"');
    const b = item.blind;
    const keyNote = String(check.key_note ?? "").trim().slice(0, 2000);
    if (b && (b.verdict === "disagree" || b.verdict === "unclear") && !issues.some((i) => ANSWER_CATEGORIES.has(i.category)) && chars(keyNote) < 30)
        problems.push(`your blind answer ${b.verdict === "unclear" ? "was unclear" : "differs from the key"}: raise the issue (e.g. Incorrect Answer, Ambiguous / Incomplete Question), or explain in key_note, with your working, why the key is right`);
    const needsAction = issues.length > 0 || item.auto.some((f) => f.fix !== "auto");
    let action = check.action ? String(check.action) : null;
    const allowed = item.role === "replacement" ? ["rewrite"] : actionsFor(item);
    if (item.role === "replacement" && needsAction)
        action = "rewrite";
    if (needsAction && !action)
        problems.push(`give action: ${allowed.map((a) => `"${a}"`).join(" or ")}`);
    if (action && !allowed.includes(action))
        problems.push(`action must be ${allowed.map((a) => `"${a}"`).join(" or ")} for ${item.role === "replacement" ? "a replacement (a replacement with problems is written again)" : `a ${LABEL[item.kind]}`}`);
    const mustReplace = issues.some((i) => REPLACE_ONLY.has(i.category)) || item.auto.some((f) => f.fix === "replace");
    if (mustReplace && isChoice(item.kind) && item.role === "original" && action && action !== "replace" && action !== "remove")
        problems.push(`this question needs action "replace" (or "remove" for a copied past-paper question): ${[...issues.filter((i) => REPLACE_ONLY.has(i.category)).map((i) => i.category), ...item.auto.filter((f) => f.fix === "replace").map((f) => f.issue)].join("; ")}`);
    if (mustReplace && !isChoice(item.kind) && item.role === "original" && action && action !== "remove")
        problems.push(`a ${LABEL[item.kind]} that does not belong in the course (or is a copy) needs action "remove": only multiple-choice questions are replaced by the plugin`);
    if (action === "fix" && !isChoice(item.kind) && check.correction && (check.correction.options !== undefined || check.correction.correct !== undefined))
        problems.push("a written question has no options or answer key to correct: change its text or explanation, or use action \"edit\" for its mark scheme");
    if (action === "edit")
        issues.forEach((i, n) => {
            if (chars(i.correction_text) < 5)
                problems.push(`issue ${n + 1}: for action "edit", give the exact change in correction_text (which part, the text or mark scheme as it should be)`);
        });
    let correction = null;
    if (action === "fix") {
        correction = check.correction && typeof check.correction === "object" ? check.correction : {};
        try {
            const fixed = applyCorrection(item, correction, index);
            const changed = changedFields(item.row, fixed);
            const left = autoFindings({ ...fixed, has_parts: item.row.has_parts }, index).filter((f) => f.fix !== "auto");
            if (left.length)
                problems.push(`after your correction the code still finds: ${left.map((f) => f.issue).join("; ")}`);
            for (const issue of issues) {
                const fields = FIX_FIELDS[issue.category];
                if (fields && !fields.some((f) => changed.includes(f)))
                    problems.push(`a fix for "${issue.category}" must change ${fields.map((f) => `correction.${f}`).join(" or ")}`);
            }
            if (changed.includes("correct") && !changed.includes("explanation") && String(item.row.explanation ?? "").trim())
                problems.push("the answer key changes, so the explanation must be corrected too: give correction.explanation reaching the new answer");
            if (issues.length && !changed.some((f) => f !== "tags" && f !== "module_id"))
                problems.push("a fix must change something: give the corrected fields in correction");
        }
        catch (error) {
            problems.push(error instanceof Error ? error.message : "the correction cannot be applied");
        }
    }
    if (problems.length)
        throw new UserFacingError(problems.map((p) => `- ${p}`).join("\n"));
    return { syllabus, syllabus_point: point, issues, action, correction, key_note: keyNote, at: new Date().toISOString() };
}
/** Checks a confirmation of the item's issues; returns what to store or throws a UserFacingError. */
export function validateConfirmation(item, confirmation, index) {
    const issues = item.check?.issues ?? [];
    const keep = [...new Set((confirmation.keep ?? []).map(Number))];
    const drop = (confirmation.drop ?? []).map((d) => ({ index: Number(d.index), reason: String(d.reason ?? "").trim().slice(0, 2000) }));
    const problems = [];
    const all = new Set([...keep, ...drop.map((d) => d.index)]);
    for (let i = 1; i <= issues.length; i++)
        if (!all.has(i))
            problems.push(`issue ${i} is neither kept nor dropped`);
    for (const n of all)
        if (!(n >= 1 && n <= issues.length))
            problems.push(`Q${item.number} has issues 1 to ${issues.length}; ${n} is not one of them`);
    if (keep.some((k) => drop.some((d) => d.index === k)))
        problems.push("an issue is both kept and dropped");
    drop.forEach((d) => {
        if (chars(d.reason) < 20)
            problems.push(`issue ${d.index}: say why it is not an error, with your working`);
    });
    if (problems.length)
        throw new UserFacingError(problems.map((p) => `- ${p}`).join("\n"));
    const kept = keep.map((k) => issues[k - 1]);
    const out = kept.some((i) => OUT_CATEGORIES.has(i.category));
    const point = String(confirmation.syllabus_point ?? item.check.syllabus_point ?? "").trim();
    if (!out && chars(point) < 8)
        throw new UserFacingError("- you withdrew the out-of-syllabus issue: give syllabus_point, the syllabus statement the question tests (with its section number)");
    // With the issues that stand, the action and correction must still hold.
    const rest = validateCheck(item, {
        syllabus: out ? "out" : "in",
        syllabus_point: point,
        issues: kept,
        action: confirmation.action ?? item.check.action,
        correction: confirmation.correction ?? item.check.correction,
        key_note: item.check.key_note || (kept.length ? "" : drop.map((d) => d.reason).join(" ")),
    }, index);
    return { keep, drop, action: rest.action, correction: rest.correction, syllabus_point: rest.syllabus_point, at: new Date().toISOString() };
}
// ---------------------------------------------------------------------------------------------------------------
// The report.
export function fullQuestionText(row) {
    const lines = [];
    if (row.title)
        lines.push(`Title: ${row.title}`);
    if (row.tree)
        lines.push(...treeText(row.tree, false));
    else
        lines.push(String(row.content ?? "").trim());
    if (passageOf(row))
        lines.push(`Passage: ${passageOf(row)}`);
    if (row.image_url)
        lines.push(`Picture: ${row.image_url}`);
    options(row).forEach((o, i) => lines.push(`${savedLetter(i)}) ${optionText(o)}`));
    return lines.join("\n");
}
const ACTION_TEXT = {
    fix: "CORRECT in place (same question id; tests keep it)",
    replace: "REPLACE with a new question on the same syllabus point, sub-module and difficulty",
    edit: "EDIT the question's parts on the dashboard or with fix_question",
    remove: "REMOVE (delete without a replacement)",
    rewrite: "REWRITE this replacement",
};
/** "Correction: content, correct answer B, tags" for the report. */
export function correctionText(item, index) {
    const f = item.finding;
    if (!f || f.action !== "fix")
        return "";
    let fixed;
    try {
        fixed = index ? applyCorrection(item, f.correction ?? {}, index) : null;
    }
    catch {
        fixed = null;
    }
    if (!fixed)
        return "";
    const parts = [];
    const c = f.correction ?? {};
    if (c.title !== undefined)
        parts.push(`title → "${fixed.title}"`);
    if (c.content !== undefined)
        parts.push(`question text → "${fixed.content}"`);
    if (c.options !== undefined)
        parts.push(`options → ${options(fixed).map((o, i) => `${savedLetter(i)}) ${optionText(o)}`).join(" | ")}`);
    if (c.correct !== undefined)
        parts.push(`answer key → ${keyOf(fixed).map(savedLetter).join(", ")}`);
    if (c.explanation !== undefined)
        parts.push(`explanation → "${fixed.explanation}"`);
    if (c.difficulty !== undefined)
        parts.push(`difficulty → ${fixed.difficulty}`);
    if (c.sub_module_id !== undefined || c.micro_module_id !== undefined)
        parts.push(`topic → ${pathOf(fixed, index)}`);
    const before = (Array.isArray(item.row.tags_jsonb) ? item.row.tags_jsonb : []).join(", ");
    const after = (fixed.tags_jsonb ?? []).join(", ");
    if (before !== after)
        parts.push(`tags → ${after}`);
    if (item.row.module_id !== fixed.module_id)
        parts.push("module → the sub-module's own module");
    return parts.join("\n");
}
/** Reason of Error: every problem, numbered, in the team's format. */
export function reasonText(item) {
    const f = item.finding;
    if (!f)
        return "";
    return f.issues
        .map((i, n) => {
        const lines = [`${n + 1}. ${i.category} | ${i.severity[0].toUpperCase()}${i.severity.slice(1)}${i.by === "code" ? " (found in code)" : ""}`, `Issue: ${i.issue}`];
        if (i.evidence)
            lines.push(`Evidence: ${i.evidence}`);
        if (i.correction_text)
            lines.push(`Correction: ${i.correction_text}`);
        return lines.join("\n");
    })
        .join("\n\n");
}
export function actionText(item, index) {
    const f = item.finding;
    if (!f)
        return "";
    const correction = correctionText(item, index);
    return `${ACTION_TEXT[f.action] ?? f.action}${correction ? `\n${correction}` : ""}`;
}
export function decisionText(item) {
    const d = item.decision;
    if (!d)
        return item.finding ? "Pending" : "";
    if (d.value === "approve")
        return "Approved";
    if (d.value === "replace")
        return "Approved: replace instead of correcting";
    if (d.value === "remove")
        return "Approved: remove (delete, no replacement)";
    return `Rejected (kept as it is)${d.note ? `: ${d.note}` : ""}`;
}
