import { randomUUID } from "node:crypto";
import { UserFacingError } from "../errors.js";
import { picturePreview, pictureLinks } from "../questions/review.js";
import { pictureProblems } from "../questions/save.js";
import { FOCUSED_TESTS } from "../questions/tests.js";
import { actionOf, applyCorrection, changedFields, correctionOf, newItem, settle, stageOf } from "./audit.js";
import { autoFindings, courseIndex, duplicateFindings, duplicatesOf, isChoice, missingVisualHint, normal, optionText, replacementProblems, teamTags } from "./checks.js";
import { checkTest, dropQuestion, fillBank, focusedShape, orderOf, swapQuestion } from "./tests.js";
/**
 * What the QA tools do with Rigorup: load a course into an audit, put a question back into the audit after a change,
 * apply approved corrections, save replacements, and finish (publish, delete, swap in tests). Every write is guarded
 * by the row's updated_at, so nothing changed by someone else since it was read is overwritten.
 */
const LOAD_FLAGS = ["in_use", "locked", "live_assignments"];
const stripTree = (tree) => Object.fromEntries(Object.entries(tree).filter(([k]) => !LOAD_FLAGS.includes(k)));
/** Every text of a question's parts, to check how it renders. */
function partTexts(node) {
    if (!node || typeof node !== "object")
        return [];
    const rubric = node.rubric && typeof node.rubric === "object" ? node.rubric : {};
    const scheme = Array.isArray(rubric.marking_scheme) ? rubric.marking_scheme : [];
    return [
        String(node.content ?? ""),
        ...(Array.isArray(node.answer_options) ? node.answer_options.map(optionText) : []),
        String(rubric.model_answer ?? ""),
        ...scheme.map((p) => String(p?.description ?? p?.text ?? "")),
        ...(Array.isArray(node.parts) ? node.parts.flatMap(partTexts) : []),
    ].filter((t) => t.trim());
}
function firstOf(node, key) {
    if (!node || typeof node !== "object")
        return null;
    if (typeof node[key] === "string" && node[key])
        return node[key];
    for (const part of Array.isArray(node.parts) ? node.parts : []) {
        const found = firstOf(part, key);
        if (found)
            return found;
    }
    return null;
}
/** A question as the audit keeps it: its row, and for one with parts its tree, and its passage's text. */
export function auditRow(row, tree, passages) {
    const r = { ...row, has_parts: Boolean(tree) };
    if (tree) {
        r.tree = stripTree(tree);
        r.parts_text = (Array.isArray(tree.parts) ? tree.parts : []).flatMap(partTexts).join("\n\n");
        // A question with parts may keep its topic on its parts only.
        for (const key of ["sub_module_id", "micro_module_id", "module_id"])
            if (!r[key])
                r[key] = firstOf(tree, key);
    }
    if (row.paragraph_id)
        r.passage_content = passages.get(row.paragraph_id) ?? null;
    return r;
}
/** The code's findings on a question; a question with parts is edited by hand, so none of its findings are fixed in code. */
export function findingsFor(row, index) {
    const found = autoFindings(row, index);
    if (!row.has_parts)
        return found;
    return found
        .filter((f) => !(f.category === "Difficulty Level Mismatch" && /no difficulty/.test(f.issue)))
        .map((f) => (f.fix === "replace" ? f : { ...f, fix: "manual" }));
}
function replacementFindings(row) {
    return replacementProblems(row).map((p) => ({
        category: /explanation|last line|Step|options are incorrect/.test(p) ? "Incorrect Solution / Explanation" : /LaTeX|dollar/.test(p) ? "Formatting / KaTeX Error" : /option/.test(p) ? "Invalid MCQ Structure" : "Ambiguous / Incomplete Question",
        severity: "major",
        issue: `replacement rule: ${p}`,
        fix: "replace",
    }));
}
/** The item's findings and hints worked out again against the rest of the audit. */
export function rebuild(audit, item, index) {
    const strict = item.role === "replacement";
    const others = audit.items.filter((o) => o.active && o !== item && !(strict && o.number === item.replaces));
    const dup = duplicatesOf(item, others, strict);
    item.auto = [...findingsFor(item.row, index), ...(dup.finding ? [dup.finding] : []), ...(strict ? replacementFindings(item.row) : [])];
    item.hints = [...dup.hints, missingVisualHint(item.row)].filter(Boolean);
}
/** Puts an item back at the start of the audit loop, with a fresh row. */
export function restart(audit, item, row, index, outcome) {
    item.history.push({ round: item.round, finding: item.finding, decision: item.decision, blind: item.blind, check: item.check, confirm: item.confirm, at: new Date().toISOString() });
    item.row = row;
    item.round += 1;
    item.blind = null;
    item.check = null;
    item.confirm = null;
    item.shown_round = null;
    item.outcome = outcome;
    rebuild(audit, item, index);
}
/** The question rows of a course, with trees and passages, as audit rows. */
export async function loadRows(ctx, courseId, subModuleId) {
    const rows = await ctx.api.listCourseQuestions(courseId, subModuleId);
    const roots = await ctx.api.listPartRoots(courseId);
    const treeIds = rows.filter((r) => r.question_type === "composite" || roots.has(r.id)).map((r) => r.id);
    const trees = new Map((treeIds.length ? await ctx.api.getTrees(treeIds) : []).map((t) => [t.id, t]));
    const passageIds = [...new Set(rows.map((r) => r.paragraph_id).filter(Boolean))];
    const passages = passageIds.length ? await ctx.api.getPassages(passageIds) : new Map();
    return rows.map((row) => auditRow(row, trees.get(row.id) ?? (treeIds.includes(row.id) ? { id: row.id, parts: [] } : null), passages));
}
/** One question again, as an audit row, or null when it is gone. */
export async function loadRow(ctx, id) {
    const row = await ctx.api.getQuestionRow(id);
    if (!row)
        return null;
    let tree = null;
    if (row.question_type === "composite" || (await ctx.api.listPartRoots(row.course_id)).has(row.id))
        tree = (await ctx.api.getTrees([row.id]))[0] ?? { id: row.id, parts: [] };
    const passages = row.paragraph_id ? await ctx.api.getPassages([row.paragraph_id]) : new Map();
    return auditRow(row, tree, passages);
}
/** The order questions are audited in: the course tree's order of sub-modules and micro-modules, then oldest first. */
export function courseOrder(tree) {
    const rank = new Map();
    let n = 0;
    for (const m of tree.modules ?? [])
        for (const s of m.sub_modules ?? []) {
            rank.set(s.id, n++);
            for (const mm of s.micro_modules ?? [])
                rank.set(mm.id, n++);
        }
    const of = (row) => rank.get(row.micro_module_id) ?? rank.get(row.sub_module_id) ?? Number.MAX_SAFE_INTEGER;
    return (a, b) => of(a) - of(b) || String(a.created_at).localeCompare(String(b.created_at)) || String(a.id).localeCompare(String(b.id));
}
/** A new audit of these rows. */
export function newAudit({ code, courseTree, rows, subModule, syllabusPdf, markSchemePdf = null, courseRubric = null, env, apiHost, who }) {
    const index = courseIndex(courseTree);
    const sorted = [...rows].sort(courseOrder(courseTree));
    const items = sorted.map((row, i) => {
        const item = newItem(i + 1, row);
        item.auto = findingsFor(row, index);
        return item;
    });
    const dups = duplicateFindings(items);
    for (const item of items) {
        const dup = dups.findings.get(item.number);
        if (dup)
            item.auto.push(dup);
        item.hints = [...(dups.hints.get(item.number) ?? []), missingVisualHint(item.row)].filter(Boolean);
    }
    const now = new Date().toISOString();
    return {
        code,
        version: 1,
        course_id: courseTree.course_id,
        course_name: courseTree.course_name ?? "(no title)",
        sub_module_id: subModule?.id ?? null,
        sub_module_title: subModule?.title ?? null,
        syllabus_pdf: syllabusPdf ?? null,
        mark_scheme_pdf: markSchemePdf ?? null,
        course_rubric: courseRubric,
        env,
        api_host: apiHost,
        started_by: who,
        created_at: now,
        updated_at: now,
        tree: courseTree,
        items,
        next_sr: 0,
        findings_at: null,
        report_at: null,
        report_path: null,
        finished_at: null,
    };
}
// -------------------------------------------------------------------------------------------------------------
// Pictures.
function treeLinks(node, label = null, out = []) {
    if (!node || typeof node !== "object")
        return out;
    for (const link of pictureLinks(node))
        out.push({ link, label });
    for (const part of Array.isArray(node.parts) ? node.parts : [])
        treeLinks(part, part.label ?? part.part_label ?? label, out);
    return out;
}
/** Downloads the item's pictures for the AI to see; returns the lines that say which picture is which. */
export async function pictures(ctx, item, images, max = 6) {
    const links = item.row.has_parts && item.row.tree ? treeLinks(item.row.tree) : pictureLinks(item.row).map((link) => ({ link, label: null }));
    const lines = [];
    for (const { link, label } of links.slice(0, max)) {
        try {
            images.push({ data: await picturePreview(await ctx.api.downloadPicture(link)), mimeType: "image/png" });
            lines.push(`Picture${label ? ` (part ${label})` : ""}: picture ${images.length} below.`);
        }
        catch (error) {
            lines.push(`Picture${label ? ` (part ${label})` : ""}: it could not be opened (${error instanceof UserFacingError ? error.message : "not a readable picture"}). A student could not see it either: raise it as Image / Diagram / Table Error.`);
        }
    }
    if (links.length > max)
        lines.push(`(${links.length - max} more pictures are not shown.)`);
    return lines;
}
// -------------------------------------------------------------------------------------------------------------
// Corrections.
/** The PATCH body for a correction: only the columns that change. */
export function patchFor(before, after) {
    const fields = changedFields(before, after);
    const map = { title: ["title"], content: ["content"], options: ["answer_options"], correct: ["correct_answers"], explanation: ["explanation"], difficulty: ["difficulty"], sub_module_id: ["sub_module_id"], micro_module_id: ["micro_module_id"], module_id: ["module_id"], tags: ["tags_jsonb"] };
    const patch = {};
    for (const f of fields)
        for (const column of map[f] ?? [])
            patch[column] = after[column] ?? null;
    return patch;
}
/**
 * Applies the approved corrections. Each question is read again first: one changed since the audit read it is put
 * back into the audit loop instead, and one that cannot change is reported. Returns report lines.
 */
export async function applyFixes(ctx, audit, index) {
    const lines = [];
    const due = audit.items.filter((it) => it.active && it.role === "original" && stageOf(it) === "flagged" && it.decision?.value === "approve" && it.finding?.round === it.round);
    let fixed = 0;
    for (const item of due) {
        const action = item.finding.action;
        if (action === "edit") {
            item.outcome = "Approved: edit it by hand (fix_question, or the Teacher dashboard) as Recommended Action says, then recheck_questions.";
            lines.push(`- Sr ${item.sr} (Q${item.number}): edit by hand with fix_question (see Recommended Action), then recheck_questions [${item.number}].`);
            continue;
        }
        if (action !== "fix")
            continue;
        let fresh;
        try {
            fresh = await loadRow(ctx, item.id);
        }
        catch (error) {
            lines.push(`- Sr ${item.sr} (Q${item.number}): not read (${error instanceof UserFacingError ? error.message : "error"}); run apply_fixes again.`);
            continue;
        }
        if (!fresh) {
            item.active = false;
            item.outcome = "No longer in Rigorup (deleted or archived since the audit).";
            lines.push(`- Sr ${item.sr} (Q${item.number}): no longer in Rigorup; nothing to fix.`);
            continue;
        }
        if (fresh.updated_at !== item.row.updated_at) {
            restart(audit, item, fresh, index, "Changed in Rigorup since the audit read it: checked again instead of fixed.");
            lines.push(`- Sr ${item.sr} (Q${item.number}): changed in Rigorup since the audit; it goes through the check again (audit_questions).`);
            continue;
        }
        let after;
        try {
            after = applyCorrection(item, correctionOf(item) ?? {}, index);
        }
        catch (error) {
            lines.push(`- Sr ${item.sr} (Q${item.number}): the correction no longer applies (${error instanceof UserFacingError ? error.message : "error"}).`);
            continue;
        }
        const patch = patchFor(item.row, after);
        if (!Object.keys(patch).length) {
            restart(audit, item, fresh, index, "Nothing to change: checked again.");
            continue;
        }
        try {
            const saved = await ctx.api.updateQuestionRow(item.id, item.row.updated_at, patch);
            if (!saved) {
                const again = await ctx.api.getQuestionRow(item.id);
                const why = again && again.updated_at !== item.row.updated_at ? "someone saved it at the same moment; run apply_fixes again after it is checked again" : "this account may not change it: only the account that made it, a manager or an admin can";
                item.outcome = `Not fixed: ${why}.`;
                lines.push(`- Sr ${item.sr} (Q${item.number}): not fixed: ${why}.`);
                continue;
            }
            const row = { ...saved, has_parts: false };
            if (item.row.passage_content !== undefined)
                row.passage_content = item.row.passage_content;
            restart(audit, item, row, index, `Fixed in place (${Object.keys(patch).join(", ")}); waiting for the check again.`);
            item.fixed = true;
            fixed += 1;
        }
        catch (error) {
            item.outcome = `Not fixed: ${error instanceof UserFacingError ? error.message : "Rigorup refused"}.`;
            lines.push(`- Sr ${item.sr} (Q${item.number}): ${item.outcome}`);
        }
    }
    return { fixed, lines };
}
// -------------------------------------------------------------------------------------------------------------
// Replacements.
/** The approved replace items, and their state. */
export function replaceItems(audit) {
    return audit.items.filter((it) => it.role === "original" && it.active && it.finding && stageOf(it) === "flagged" && (it.decision?.value === "replace" || (it.decision?.value === "approve" && it.finding.action === "replace")));
}
const lettersOf = (text, count) => {
    const letters = String(text ?? "").toUpperCase().split(/[\s,;/]+|\band\b/i).map((l) => l.trim()).filter(Boolean);
    const positions = letters.map((l) => l.charCodeAt(0) - 65);
    if (!letters.length || letters.some((l) => !/^[A-Z]$/.test(l)) || positions.some((p) => p < 0 || p >= count))
        return null;
    return [...new Set(positions)].sort((a, b) => a - b);
};
/** Checks and saves replacement drafts. Returns {saved: [{sr, number, id}], refused: [{sr, problems}]}. */
export async function saveReplacements(ctx, audit, index, questions) {
    const refused = [];
    const ready = [];
    const wanted = new Map(replaceItems(audit).map((it) => [it.sr, it]));
    const seen = new Set();
    for (const q of questions) {
        const parent = wanted.get(q.sr);
        const problems = [];
        if (seen.has(q.sr))
            problems.push("sent twice in this call");
        seen.add(q.sr);
        if (!parent) {
            refused.push({ sr: q.sr, problems: [`Sr ${q.sr} is not an approved replacement (decide_findings approves them; audit_status lists them)`] });
            continue;
        }
        if (!isChoice(parent.kind))
            problems.push("only multiple-choice questions are replaced by the plugin");
        if (parent.row.paragraph_id)
            problems.push("the old question uses a shared reading passage: write its replacement on the Teacher dashboard with the passage, then recheck_questions");
        const current = parent.replacement ? audit.items[parent.replacement - 1] : null;
        if (current?.active && stageOf(current) !== "flagged")
            problems.push(`it already has replacement Q${current.number} [${current.id}] (${stageOf(current) === "clean" ? "checked, no problems" : "waiting for its check in audit_questions"})`);
        const correction = parent.finding.correction ?? {};
        const subId = correction.sub_module_id ?? parent.row.sub_module_id;
        const sub = index.subs.get(subId);
        if (!sub)
            problems.push("the old question has no sub-module of this course: fix its topic first");
        const opts = q.options.map((t) => ({ text: String(t).trim() }));
        const key = lettersOf(q.correct, opts.length);
        if (!key)
            problems.push(`correct must be option letters A–${String.fromCharCode(64 + opts.length)}, e.g. "B"`);
        const row = {
            id: "(new)",
            title: q.title.trim(),
            content: q.content.trim(),
            question_type: parent.kind === "multi" ? "multi_select" : "multiple_choice",
            difficulty: correction.difficulty ?? parent.row.difficulty,
            explanation: q.explanation.trim(),
            answer_options: opts,
            correct_answers: key ?? [],
            sub_module_id: subId,
            micro_module_id: correction.sub_module_id ? (correction.micro_module_id ?? null) : (correction.micro_module_id ?? parent.row.micro_module_id ?? null),
            module_id: sub?.moduleId ?? parent.row.module_id,
            image_url: q.image_url?.trim() || null,
            status: "draft",
            tags_jsonb: parent.row.tags_jsonb,
            created_at: new Date().toISOString(),
        };
        if (row.micro_module_id && index.micros.get(row.micro_module_id)?.subId !== row.sub_module_id)
            row.micro_module_id = null;
        // A new question is never a copy of a past paper: its sub-module's tags, then the old question's other tags.
        row.tags_jsonb = teamTags(row, index, true);
        if (row.image_url)
            problems.push(...pictureProblems({ image_url: row.image_url }, ctx.config.supabaseUrl, "image_url"));
        if (!["easy", "medium", "hard"].includes(String(row.difficulty)))
            problems.push("the old question has no difficulty: give the right one in the report's correction first");
        problems.push(...replacementProblems(row));
        problems.push(...findingsFor(row, index).map((f) => f.issue));
        // The old question is checked on its own below: it is about to go, and the same text is refused there.
        const others = audit.items.filter((o) => o.active && o !== current && o !== parent);
        const dup = duplicatesOf({ number: 0, row }, others, true);
        if (dup.finding)
            problems.push(dup.finding.issue);
        for (const r of ready)
            if (normal(r.row.content) === normal(row.content))
                problems.push(`it repeats the replacement for Sr ${r.parent.sr} in this call`);
        if (normal(row.content) === normal(parent.row.content))
            problems.push("it has the same text as the old question");
        if (problems.length) {
            refused.push({ sr: q.sr, problems: [...new Set(problems)] });
            continue;
        }
        ready.push({ parent, current, row, point: q.syllabus_point.trim() });
    }
    // A replacement that failed its check is deleted before its new one is saved.
    const go = [];
    for (const r of ready) {
        if (r.current?.active) {
            try {
                const gone = await ctx.api.deleteQuestionRow(r.current.id);
                if (!gone) {
                    refused.push({ sr: r.parent.sr, problems: [`the failed draft Q${r.current.number} [${r.current.id}] could not be deleted (this account may not delete it); delete it on the dashboard, then send this again`] });
                    continue;
                }
            }
            catch (error) {
                refused.push({ sr: r.parent.sr, problems: [`the failed draft Q${r.current.number} could not be deleted: ${error instanceof UserFacingError ? error.message : "error"}`] });
                continue;
            }
            r.current.active = false;
            r.current.outcome = "Deleted: it failed the check and was written again.";
        }
        go.push(r);
    }
    const saved = [];
    if (!go.length)
        return { saved, refused };
    const request = (r, i) => {
        const out = { key: `sr${r.parent.sr}`, title: r.row.title, content: r.row.content, question_type: r.row.question_type, difficulty: r.row.difficulty, explanation: r.row.explanation, answer_options: r.row.answer_options, correct_answers: r.row.correct_answers, module_id: r.row.module_id, sub_module_id: r.row.sub_module_id, tags_jsonb: r.row.tags_jsonb };
        if (r.row.micro_module_id)
            out.micro_module_id = r.row.micro_module_id;
        if (r.row.image_url)
            out.image_url = r.row.image_url;
        return out;
    };
    for (let start = 0; start < go.length; start += 200) {
        const batch = go.slice(start, start + 200);
        const outcome = await ctx.api.importQuestions({ source: "ai_generated", course_id: audit.course_id, upload_id: randomUUID(), status: "draft", questions: batch.map(request), passages: [] });
        if (!outcome.ok) {
            const byKey = new Map();
            for (const p of outcome.problems ?? [])
                for (const e of p.errors ?? [])
                    (byKey.get(String(p.key ?? p.index)) ?? byKey.set(String(p.key ?? p.index), []).get(String(p.key ?? p.index))).push(`${e.field ? `${e.field}: ` : ""}${e.error ?? e.message ?? "refused"}`);
            for (const [i, r] of batch.entries())
                refused.push({ sr: r.parent.sr, problems: byKey.get(`sr${r.parent.sr}`) ?? byKey.get(String(i)) ?? [`not saved: ${outcome.message}`] });
            continue;
        }
        for (const [i, s] of outcome.saved.entries()) {
            const r = batch[s.index ?? i];
            if (!r)
                continue;
            const row = (await ctx.api.getQuestionRow(s.id)) ?? { ...r.row, id: s.id };
            const item = newItem(audit.items.length + 1, { ...row, has_parts: false }, "replacement", r.parent.number);
            item.point = r.point;
            audit.items.push(item);
            rebuild(audit, item, index);
            r.parent.replacement = item.number;
            r.parent.outcome = `Replacement Q${item.number} [${s.id}] saved as a draft; waiting for its check.`;
            item.outcome = "Saved as a draft; waiting for its check.";
            saved.push({ sr: r.parent.sr, number: item.number, id: s.id });
        }
    }
    return { saved, refused };
}
// -------------------------------------------------------------------------------------------------------------
// Finishing.
/** What still stands in the way of a finished audit, as lines. */
export function openWork(audit) {
    const lines = [];
    const loop = audit.items.filter((it) => it.active && ["blind", "check", "confirm"].includes(stageOf(it)));
    if (loop.length)
        lines.push(`${loop.length} question${loop.length === 1 ? " is" : "s are"} still in the audit loop (audit_questions, confirm_flags): ${loop.slice(0, 20).map((it) => `Q${it.number}`).join(", ")}${loop.length > 20 ? ", …" : ""}`);
    for (const it of audit.items) {
        if (!it.active || it.role !== "original" || stageOf(it) !== "flagged")
            continue;
        const f = it.finding;
        const d = it.decision;
        if (!d) {
            lines.push(`Sr ${it.sr} (Q${it.number}): waiting for the reviewer's decision`);
            continue;
        }
        if (d.value === "reject")
            continue;
        const action = d.value === "approve" ? f.action : d.value;
        if (action === "fix")
            lines.push(`Sr ${it.sr} (Q${it.number}): approved fix not applied yet (apply_fixes)`);
        else if (action === "edit")
            lines.push(`Sr ${it.sr} (Q${it.number}): approved edit not done yet (fix_question, then recheck_questions)`);
        else if (action === "replace") {
            const rep = it.replacement ? audit.items[it.replacement - 1] : null;
            if (!rep || !rep.active)
                lines.push(`Sr ${it.sr} (Q${it.number}): needs its replacement (save_replacements)`);
            else if (stageOf(rep) === "flagged")
                lines.push(`Sr ${it.sr} (Q${it.number}): its replacement Q${rep.number} failed the check; write another (save_replacements)`);
            else if (stageOf(rep) !== "clean")
                lines.push(`Sr ${it.sr} (Q${it.number}): its replacement Q${rep.number} is waiting for its check`);
            else
                lines.push(`Sr ${it.sr} (Q${it.number}): replacement Q${rep.number} is ready; finish_audit puts it in`);
        }
        else if (action === "remove")
            lines.push(`Sr ${it.sr} (Q${it.number}): approved removal; finish_audit deletes it`);
    }
    return lines;
}
const difficultyKey = (d) => (d === "easy" || d === "hard" ? d : "medium");
/**
 * Puts the reviewed replacements in and removes the approved removals: deletes the old question, publishes its
 * replacement when the old one was published, and swaps it into every test. Returns report lines.
 */
export async function finishAudit(ctx, audit, index) {
    const lines = [];
    let tests = null;
    const loadTests = async () => (tests ??= await ctx.api.listCourseTests(audit.course_id));
    const testsWith = async (id) => (await loadTests()).filter((t) => orderOf(t).includes(id));
    const saveTest = async (test, testData, what) => {
        try {
            const saved = await ctx.api.updateTest(test.id, audit.course_id, test.updated_at, { test_data: testData });
            if (!saved)
                return `test "${test.description ?? test.id}" was not changed (changed by someone else meanwhile, or this account may not change it): check_tests reports it`;
            test.test_data = testData;
            test.updated_at = saved.updated_at ?? test.updated_at;
            return null;
        }
        catch (error) {
            return `test "${test.description ?? test.id}" was not changed: ${error instanceof UserFacingError ? error.message : "error"} (${what})`;
        }
    };
    const stale = async (item) => {
        const fresh = await ctx.api.getQuestionRow(item.id);
        if (!fresh)
            return { gone: true };
        if (fresh.updated_at !== item.row.updated_at)
            return { changed: fresh };
        return { fresh };
    };
    let replaced = 0;
    let removed = 0;
    for (const parent of replaceItems(audit)) {
        const rep = parent.replacement ? audit.items[parent.replacement - 1] : null;
        if (!rep?.active || stageOf(rep) !== "clean")
            continue;
        const p = await stale(parent);
        if (p.changed) {
            restart(audit, parent, { ...p.changed, has_parts: false, passage_content: parent.row.passage_content }, index, "Changed in Rigorup since the audit read it: checked again before anything is replaced.");
            lines.push(`- Sr ${parent.sr}: the old question was changed in Rigorup since the audit; it goes through the check again. Nothing replaced.`);
            continue;
        }
        const r = await stale(rep);
        if (r.gone) {
            rep.active = false;
            rep.outcome = "Deleted on the dashboard.";
            lines.push(`- Sr ${parent.sr}: its replacement draft was deleted on the dashboard; write another with save_replacements.`);
            continue;
        }
        if (r.changed) {
            restart(audit, rep, { ...r.changed, has_parts: false }, index, "Changed on the dashboard after its check: checked again.");
            lines.push(`- Sr ${parent.sr}: its replacement Q${rep.number} was changed on the dashboard after its check; it goes through the check again.`);
            continue;
        }
        if (!p.gone) {
            try {
                const deleted = await ctx.api.deleteQuestionRow(parent.id);
                if (!deleted) {
                    parent.outcome = "Not replaced: the old question could not be deleted (only the account that made it or an admin may). Nothing changed.";
                    lines.push(`- Sr ${parent.sr}: ${parent.outcome}`);
                    continue;
                }
            }
            catch (error) {
                parent.outcome = `Not replaced: ${error instanceof UserFacingError ? error.message : "Rigorup refused to delete the old question"}. Nothing changed.`;
                lines.push(`- Sr ${parent.sr}: ${parent.outcome}`);
                continue;
            }
        }
        const notes = [];
        let status = rep.row.status ?? "draft";
        if (parent.row.status === "published" && status !== "published") {
            try {
                const saved = await ctx.api.updateQuestionRow(rep.id, rep.row.updated_at, { status: "published" });
                if (saved) {
                    rep.row = { ...rep.row, ...saved };
                    status = "published";
                }
                else
                    notes.push("it could not be published: publish it on the dashboard");
            }
            catch (error) {
                notes.push(`it could not be published (${error instanceof UserFacingError ? error.message : "error"}): publish it on the dashboard`);
            }
        }
        let swapped = 0;
        for (const test of await testsWith(parent.id)) {
            let data = swapQuestion(test.test_data, parent.id, rep.id);
            const before = difficultyKey(parent.row.difficulty);
            const after = difficultyKey(rep.row.difficulty);
            const d = data.analytics?.difficultyDistribution;
            if (before !== after && d && typeof d === "object") {
                d[before] = Math.max(0, Number(d[before] ?? 0) - 1);
                d[after] = Number(d[after] ?? 0) + 1;
            }
            const problem = await saveTest(test, data, "swap");
            if (problem)
                notes.push(problem);
            else
                swapped += 1;
        }
        parent.active = false;
        parent.outcome = `Replaced by Q${rep.number} [${rep.id}] (${status}); old question deleted; put into ${swapped} test${swapped === 1 ? "" : "s"}.${notes.length ? ` Note: ${notes.join("; ")}.` : ""}`;
        rep.outcome = `In use: replaces Q${parent.number} [${parent.id}] (${status}).`;
        replaced += 1;
    }
    for (const item of audit.items) {
        if (!item.active || item.role !== "original" || stageOf(item) !== "flagged")
            continue;
        const action = item.decision?.value === "remove" || (item.decision?.value === "approve" && item.finding?.action === "remove");
        if (!action)
            continue;
        const s = await stale(item);
        if (s.changed) {
            const row = await loadRow(ctx, item.id);
            if (row)
                restart(audit, item, row, index, "Changed in Rigorup since the audit read it: checked again before it is removed.");
            lines.push(`- Sr ${item.sr}: changed in Rigorup since the audit; it goes through the check again. Not removed.`);
            continue;
        }
        if (!s.gone) {
            let result;
            try {
                result = item.row.has_parts ? await ctx.api.deleteQuestionTree(item.id) : { ok: (await ctx.api.deleteQuestionRow(item.id)) > 0, message: "only the account that made it or an admin may delete it" };
            }
            catch (error) {
                result = { ok: false, message: error instanceof UserFacingError ? error.message : "Rigorup refused" };
            }
            if (!result.ok) {
                item.outcome = `Not removed: ${result.message}.`;
                lines.push(`- Sr ${item.sr}: ${item.outcome}`);
                continue;
            }
        }
        const notes = [];
        let dropped = 0;
        for (const test of await testsWith(item.id)) {
            const problem = await saveTest(test, dropQuestion(test.test_data, item.id, item.row), "remove");
            if (problem)
                notes.push(problem);
            else
                dropped += 1;
        }
        item.active = false;
        item.outcome = `Removed (deleted) and taken out of ${dropped} test${dropped === 1 ? "" : "s"}.${notes.length ? ` Note: ${notes.join("; ")}.` : ""}`;
        removed += 1;
    }
    return { replaced, removed, lines };
}
// -------------------------------------------------------------------------------------------------------------
// Tests.
/** Ids an audit of this course still has open problems on, so they are never used to fill a test. */
export function openIds(audits, courseId) {
    const ids = new Set();
    for (const audit of audits) {
        if (audit.course_id !== courseId)
            continue;
        for (const it of audit.items ?? [])
            if (it.active && (stageOf(it) === "flagged" ? it.decision?.value !== "reject" : it.role === "replacement"))
                ids.add(it.id);
    }
    return ids;
}
/** Every test of the course against the team's rules; with fix, fills and renames Focused tests. */
export async function checkTests(ctx, courseId, courseTree, fix, exclude) {
    const index = courseIndex(courseTree);
    const rows = await ctx.api.listCourseQuestions(courseId);
    const rowsById = new Map(rows.map((r) => [r.id, r]));
    const tests = await ctx.api.listCourseTests(courseId);
    const missing = [...new Set(tests.flatMap(orderOf).filter((id) => !rowsById.has(id)))];
    const elsewhere = missing.length ? await ctx.api.getQuestionRowsById(missing) : new Map();
    const archived = new Set();
    for (const [id, row] of elsewhere) {
        rowsById.set(id, row);
        archived.add(id);
    }
    const bank = fillBank(rows, exclude);
    const lines = [];
    const levelsBySub = new Map();
    let changed = 0;
    let problemsFound = 0;
    for (const test of tests) {
        const result = checkTest(test, rowsById, index, bank);
        const shape = result.shape ?? focusedShape(test, rowsById, index);
        if (shape)
            (levelsBySub.get(shape.sub.id) ?? levelsBySub.set(shape.sub.id, new Set()).get(shape.sub.id)).add(shape.level.level);
        const problems = [...result.problems];
        const inArchive = orderOf(test).filter((id) => archived.has(id));
        if (inArchive.length)
            problems.push(`${inArchive.length} of its questions ${inArchive.length === 1 ? "is" : "are"} archived or in another course (a person decides): ${inArchive.slice(0, 5).join(", ")}`);
        const minutes = shape ? FOCUSED_TESTS.find((t) => t.level === shape.level.level)?.minutes : null;
        const wrongTime = minutes && test.time_limit_minutes !== minutes;
        if (wrongTime)
            problems.push(`its time is ${test.time_limit_minutes ?? "not set"} minutes; a ${shape.level.level} Focused test has ${minutes}`);
        if (!problems.length)
            continue;
        problemsFound += 1;
        const name = test.description?.trim() || "(no name)";
        const head = `- "${name}" (${test.type ?? "test"}, ${test.status ?? "?"}) [${test.id}]`;
        if (!fix) {
            lines.push(`${head}: ${problems.join("; ")}.`);
            continue;
        }
        const patch = {};
        if (result.fix) {
            patch.description = result.fix.description;
            patch.test_data = result.fix.test_data;
            patch.metadata = result.fix.metadata;
            if (result.fix.added.length)
                for (const id of result.fix.added)
                    for (const list of bank.values()) {
                        const at = list.findIndex((r) => r.id === id);
                        if (at >= 0)
                            list.splice(at, 1);
                    }
        }
        if (wrongTime)
            patch.time_limit_minutes = minutes;
        if (!Object.keys(patch).length) {
            lines.push(`${head}: ${problems.join("; ")}. Nothing the plugin may change: a person decides.`);
            continue;
        }
        try {
            const saved = await ctx.api.updateTest(test.id, courseId, test.updated_at, patch);
            if (!saved) {
                lines.push(`${head}: ${problems.join("; ")}. NOT changed: someone changed it meanwhile, or this account may not change it.`);
                continue;
            }
            changed += 1;
            const did = [result.fix?.added.length ? `added ${result.fix.added.length} question${result.fix.added.length === 1 ? "" : "s"}` : null, result.fix?.removed.length ? `took out ${result.fix.removed.length} missing question${result.fix.removed.length === 1 ? "" : "s"}` : null, patch.description && patch.description !== test.description ? `renamed to "${patch.description}"` : null, patch.time_limit_minutes ? `time set to ${minutes} minutes` : null].filter(Boolean);
            lines.push(`${head}: ${problems.join("; ")}. Changed: ${did.join(", ") || "counts updated"}.`);
        }
        catch (error) {
            lines.push(`${head}: ${problems.join("; ")}. NOT changed: ${error instanceof UserFacingError ? error.message : "error"}.`);
        }
    }
    // Sub-modules with published MCQs but without their four Focused tests.
    const withQuestions = new Set(rows.filter((r) => r.status === "published" && r.question_type === "multiple_choice" && r.sub_module_id).map((r) => r.sub_module_id));
    const gaps = [];
    for (const sub of index.subs.values()) {
        if (!withQuestions.has(sub.id))
            continue;
        const have = levelsBySub.get(sub.id) ?? new Set();
        const lack = FOCUSED_TESTS.map((t) => t.level).filter((l) => !have.has(l));
        if (lack.length)
            gaps.push(`- ${sub.title}: no ${lack.join(", ")} Focused test${lack.length === 1 ? "" : "s"}`);
    }
    return { tests: tests.length, problemsFound, changed, lines, gaps };
}
