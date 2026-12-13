import { formatProblems } from "./math.js";
import { hasMarkdownTable, IMAGE_BASED_TAG, IMAGE_TAG, OPEN_ENDED_TAG, subModuleTags, TABLE_BASED_TAG, TABLE_TAG } from "../questions/tags.js";
/**
 * The checks made in code on every question, before the AI looks at it. Each finding is objective: the code can
 * show it, so the AI cannot clear it. Each has the team's error category, a severity, what is wrong, and how it is
 * put right:
 * - "auto": the plugin computes the fix itself (tags, a module that does not match its sub-module);
 * - "ai": the AI must give the corrected value in its check (text, difficulty, sub-module);
 * - "replace": the question is replaced by a new one (a redundant duplicate, a broken structure).
 */
export const CATEGORIES = [
    "Wrong Board / Curriculum",
    "Out of Syllabus",
    "Wrong Qualification / Grade / Academic Level",
    "Wrong Tier / Pathway",
    "Wrong Subject",
    "Incorrect Module / Sub-module / Topic Tagging",
    "Conceptual / Factual Error",
    "Incorrect Answer",
    "Incorrect Solution / Explanation",
    "Ambiguous / Incomplete Question",
    "Invalid MCQ Structure",
    "Duplicate Question",
    "Repeated Question Template",
    "Missing Content",
    "Difficulty Level Mismatch",
    "Grammar / Spelling / Language",
    "Formatting / KaTeX Error",
    "Image / Diagram / Table Error",
];
/** Categories that mean the question does not belong in the course at all: it is replaced, never fixed. */
export const REPLACE_ONLY = new Set(["Wrong Board / Curriculum", "Out of Syllabus", "Wrong Qualification / Grade / Academic Level", "Wrong Tier / Pathway", "Wrong Subject", "Duplicate Question", "Repeated Question Template"]);
export const SEVERITIES = ["critical", "major", "minor"];
export const DIFFICULTIES = ["easy", "medium", "hard"];
/** The question's kind for the audit: a single-answer MCQ, a multi-select, a written answer, or a question with parts. */
export function kindOf(row) {
    if (row.has_parts)
        return "tree";
    const type = String(row.question_type ?? "");
    if (type === "multiple_choice" || type === "true_false")
        return "mcq";
    if (type === "multi_select")
        return "multi";
    return "written";
}
export const isChoice = (kind) => kind === "mcq" || kind === "multi";
const options = (row) => (Array.isArray(row.answer_options) ? row.answer_options : []);
export const optionText = (o) => String(o && typeof o === "object" ? (o.text ?? "") : (o ?? "")).trim();
const keyOf = (row) => [...new Set((Array.isArray(row.correct_answers) ? row.correct_answers : []).map(Number))].sort((a, b) => a - b);
const tagsOf = (row) => (Array.isArray(row.tags_jsonb) ? row.tags_jsonb.map((t) => String(t)) : []);
/** Text compared for duplicates: lower case, maths markers and punctuation dropped, spaces collapsed. */
export function normal(text) {
    return String(text ?? "")
        .toLowerCase()
        .replace(/\\[()[\]]|\$\$?/g, " ")
        .replace(/[^\p{L}\p{N}+\-−×÷=<>^/.%]+/gu, " ")
        .replace(/\s+/g, " ")
        .trim();
}
/** The course's sub-modules and micro-modules by id, with their parents and titles. */
export function courseIndex(tree) {
    const modules = new Map();
    const subs = new Map();
    const micros = new Map();
    for (const m of tree.modules ?? []) {
        modules.set(m.id, { id: m.id, title: m.title?.trim() || "(no title)" });
        for (const s of m.sub_modules ?? []) {
            subs.set(s.id, { id: s.id, title: s.title?.trim() || "", moduleId: m.id });
            for (const mm of s.micro_modules ?? [])
                micros.set(mm.id, { id: mm.id, title: mm.title?.trim() || "", subId: s.id });
        }
    }
    const allSubTags = new Map();
    for (const s of subs.values()) {
        if (!s.title)
            continue;
        for (const variant of subTagVariants(s.title))
            allSubTags.set(variant, s.id);
    }
    return { modules, subs, micros, allSubTags };
}
/** Every way a sub-module's tag has been written: the team's forms and the exact title, compared in lower case. */
export function subTagVariants(title) {
    return [...new Set([...subModuleTags(title), String(title).trim().toLowerCase()])];
}
/** "Module > Sub-module > Micro-module" for the report. */
export function pathOf(row, index) {
    const sub = index.subs.get(row.sub_module_id);
    const micro = index.micros.get(row.micro_module_id);
    const module = index.modules.get(row.module_id ?? sub?.moduleId);
    return [module?.title, sub?.title, micro?.title].filter(Boolean).join(" > ") || "(no module)";
}
/** A past paper's code tag, e.g. "0610/22" or "0266/02". */
export const PAPER_CODE = /^\d{4}\/\d{1,2}$/;
/**
 * True for a question copied from a past paper: by the team's rules it is tagged with the paper's details only
 * (month, year, paper number, code, and "openendedquestion" for a written paper), never with a sub-module.
 */
export function isPaperCopy(row, index) {
    const lower = tagsOf(row).map((t) => t.trim().toLowerCase());
    return lower.some((t) => PAPER_CODE.test(t)) && !lower.some((t) => index.allSubTags.has(t));
}
/**
 * The question's tags by the academic team's rules: its sub-module's tags, "table"/"tablebasedquestion" when its
 * text has a Markdown table, "image"/"imagebasedquestion" when it has a picture, then every other tag it already had
 * (paper details, its own topic words) except those of another sub-module and the technical tags, which are recomputed.
 * A question copied from a past paper keeps its paper's details only (fresh: a new question is never a copy).
 */
export function teamTags(row, index, fresh = false) {
    if (!fresh && isPaperCopy(row, index)) {
        const seen = new Set();
        return tagsOf(row)
            .map((t) => t.trim())
            .filter((t) => {
            const lower = t.toLowerCase();
            if (!t || seen.has(lower) || (lower === OPEN_ENDED_TAG && isChoice(kindOf(row))))
                return false;
            seen.add(lower);
            return true;
        });
    }
    const sub = index.subs.get(row.sub_module_id);
    const own = sub?.title ? subModuleTags(sub.title) : [];
    const technical = new Set([TABLE_TAG, TABLE_BASED_TAG, IMAGE_TAG, IMAGE_BASED_TAG]);
    const texts = [row.content, ...options(row).map(optionText)];
    const tags = [...own];
    if (texts.some((t) => hasMarkdownTable(t)))
        tags.push(TABLE_TAG, TABLE_BASED_TAG);
    if (typeof row.image_url === "string" && row.image_url.trim())
        tags.push(IMAGE_TAG, IMAGE_BASED_TAG);
    const seen = new Set(tags.map((t) => t.toLowerCase()));
    for (const tag of tagsOf(row)) {
        const lower = tag.trim().toLowerCase();
        if (!lower || seen.has(lower) || technical.has(lower) || index.allSubTags.has(lower))
            continue;
        if (lower === OPEN_ENDED_TAG && isChoice(kindOf(row)))
            continue;
        seen.add(lower);
        tags.push(tag.trim());
    }
    return tags;
}
/** What is wrong with the question's tags by the team's rules, or [] when they are right. */
export function tagProblems(row, index) {
    const problems = [];
    const tags = tagsOf(row);
    const lower = tags.map((t) => t.trim().toLowerCase());
    const sub = index.subs.get(row.sub_module_id);
    if (!tags.length)
        problems.push("it has no tags");
    if (isPaperCopy(row, index)) {
        // A question copied from a past paper: its paper's details only.
        if (lower.includes(OPEN_ENDED_TAG) && isChoice(kindOf(row)))
            problems.push(`a multiple-choice question has the tag "${OPEN_ENDED_TAG}"`);
        if (new Set(lower).size !== lower.length)
            problems.push("a tag is repeated");
        return problems;
    }
    if (sub?.title) {
        const missing = subModuleTags(sub.title).filter((t) => !lower.includes(t));
        if (missing.length)
            problems.push(`it lacks its sub-module tag${missing.length === 1 ? "" : "s"} ("${missing.join('", "')}")`);
    }
    const others = [...new Set(lower.filter((t) => index.allSubTags.has(t) && index.allSubTags.get(t) !== row.sub_module_id))];
    const ownTitle = sub?.title ? new Set(subTagVariants(sub.title)) : new Set();
    const foreign = others.filter((t) => !ownTitle.has(t));
    if (foreign.length)
        problems.push(`it has the tag of another sub-module: "${foreign.join('", "')}"`);
    const table = [row.content, ...options(row).map(optionText)].some((t) => hasMarkdownTable(t));
    const image = typeof row.image_url === "string" && row.image_url.trim() !== "";
    const has = (t) => lower.includes(t);
    if (table && !(has(TABLE_TAG) && has(TABLE_BASED_TAG)))
        problems.push(`it has a table but not both tags "${TABLE_TAG}" and "${TABLE_BASED_TAG}"`);
    if (!table && (has(TABLE_TAG) || has(TABLE_BASED_TAG)))
        problems.push(`it is tagged as a table question but has no table`);
    if (image && !(has(IMAGE_TAG) && has(IMAGE_BASED_TAG)))
        problems.push(`it has a picture but not both tags "${IMAGE_TAG}" and "${IMAGE_BASED_TAG}"`);
    if (!image && (has(IMAGE_TAG) || has(IMAGE_BASED_TAG)) && !row.has_parts)
        problems.push(`it is tagged as a picture question but has no picture`);
    if (has(OPEN_ENDED_TAG) && isChoice(kindOf(row)))
        problems.push(`a multiple-choice question has the tag "${OPEN_ENDED_TAG}"`);
    if (new Set(lower).size !== lower.length)
        problems.push("a tag is repeated");
    return problems;
}
/** One finding made in code. */
const finding = (category, severity, issue, fix, field = null) => ({ category, severity, issue, fix, ...(field ? { field } : {}) });
/**
 * Every finding the code can make on one question (duplicates are found across the bank by duplicateFindings).
 * row: the question as Rigorup stores it, with has_parts and, for a question with parts, parts_text (its parts' text).
 */
export function autoFindings(row, index) {
    const found = [];
    const kind = kindOf(row);
    // Structure of a multiple-choice question.
    if (isChoice(kind)) {
        const opts = options(row);
        const key = keyOf(row);
        const texts = opts.map(optionText);
        if (row.question_type === "true_false") {
            if (opts.length !== 2)
                found.push(finding("Invalid MCQ Structure", "major", `a true/false question has ${opts.length} options instead of 2`, "replace"));
        }
        else if (opts.length !== 4)
            found.push(finding("Invalid MCQ Structure", "major", `it has ${opts.length} option${opts.length === 1 ? "" : "s"}; Rigorup MCQs have exactly four (A–D)`, opts.length < 2 ? "replace" : "ai", "options"));
        const empty = texts.map((t, i) => (t ? null : String.fromCharCode(65 + i))).filter(Boolean);
        if (empty.length)
            found.push(finding("Invalid MCQ Structure", "major", `option${empty.length === 1 ? "" : "s"} ${empty.join(", ")} ${empty.length === 1 ? "is" : "are"} empty`, "ai", "options"));
        const seen = new Map();
        texts.forEach((t, i) => {
            const n = normal(t);
            if (!n)
                return;
            if (seen.has(n))
                found.push(finding("Invalid MCQ Structure", "major", `options ${String.fromCharCode(65 + seen.get(n))} and ${String.fromCharCode(65 + i)} are the same ("${t.slice(0, 80)}")`, "ai", "options"));
            else
                seen.set(n, i);
        });
        const outside = key.filter((k) => !Number.isInteger(k) || k < 0 || k >= opts.length);
        if (!key.length)
            found.push(finding("Incorrect Answer", "critical", "it has no answer key", "ai", "correct"));
        else if (outside.length)
            found.push(finding("Incorrect Answer", "critical", `its answer key points at an option that does not exist (position ${outside.join(", ")})`, "ai", "correct"));
        else if (kind === "mcq" && key.length !== 1)
            found.push(finding("Incorrect Answer", "critical", `a single-answer question has ${key.length} correct options in its key`, "ai", "correct"));
        else if (kind === "multi" && key.length < 2)
            found.push(finding("Invalid MCQ Structure", "major", "a multi-select question has only one correct option", "ai", "correct"));
    }
    // Text that is missing or does not render.
    if (!String(row.content ?? "").trim() && !row.has_parts && !row.image_url)
        found.push(finding("Missing Content", "critical", "the question has no text", "replace"));
    for (const p of formatProblems(row.content, "question text"))
        found.push(finding("Formatting / KaTeX Error", "major", p, "ai", "content"));
    if (isChoice(kind))
        options(row).forEach((o, i) => {
            for (const p of formatProblems(optionText(o), `option ${String.fromCharCode(65 + i)}`))
                found.push(finding("Formatting / KaTeX Error", "major", p, "ai", "options"));
        });
    for (const p of formatProblems(row.explanation, "explanation"))
        found.push(finding("Formatting / KaTeX Error", "minor", p, "ai", "explanation"));
    for (const p of formatProblems(row.title, "title"))
        found.push(finding("Formatting / KaTeX Error", "minor", p, "ai", "title"));
    if (typeof row.parts_text === "string")
        for (const p of formatProblems(row.parts_text, "a part"))
            found.push(finding("Formatting / KaTeX Error", "major", p, "manual"));
    if (isChoice(kind) && !String(row.explanation ?? "").trim())
        found.push(finding("Incorrect Solution / Explanation", "major", "it has no explanation", "ai", "explanation"));
    // Difficulty, topic and tags.
    if (!DIFFICULTIES.includes(String(row.difficulty ?? "")))
        found.push(finding("Difficulty Level Mismatch", "major", "it has no difficulty, so Focused tests cannot pick it", "ai", "difficulty"));
    const sub = index.subs.get(row.sub_module_id);
    if (!row.sub_module_id)
        found.push(finding("Incorrect Module / Sub-module / Topic Tagging", "major", "it has no sub-module, so Focused tests cannot pick it", "ai", "sub_module"));
    else if (!sub)
        found.push(finding("Incorrect Module / Sub-module / Topic Tagging", "major", "its sub-module is not in this course's structure", "ai", "sub_module"));
    else {
        if (row.micro_module_id && index.micros.get(row.micro_module_id)?.subId !== row.sub_module_id)
            found.push(finding("Incorrect Module / Sub-module / Topic Tagging", "major", index.micros.has(row.micro_module_id) ? "its micro-module belongs to another sub-module" : "its micro-module is not in this course's structure", "ai", "sub_module"));
        if (row.module_id !== sub.moduleId)
            found.push(finding("Incorrect Module / Sub-module / Topic Tagging", "minor", "its module is not the module its sub-module belongs to", "auto"));
    }
    if (!row.has_parts) {
        const tags = tagProblems(row, index);
        if (tags.length)
            found.push(finding("Incorrect Module / Sub-module / Topic Tagging", "minor", `tags: ${tags.join("; ")}`, "auto"));
    }
    return found;
}
const trigrams = (text) => {
    const set = new Set();
    const t = ` ${text} `;
    for (let i = 0; i + 3 <= t.length; i++)
        set.add(t.slice(i, i + 3));
    return set;
};
const jaccard = (a, b) => {
    if (!a.size || !b.size)
        return 0;
    let shared = 0;
    for (const x of a)
        if (b.has(x))
            shared += 1;
    return shared / (a.size + b.size - shared);
};
/**
 * How alike two questions are, by their keyed text (see duplicateFindings): "near" when they look like the same
 * question (same text; or very similar text and three or more options in common; or fairly similar text and the same
 * four options), "template" when the wording is very similar but the numbers or options differ, else null.
 */
function likeness(a, b) {
    const sameStem = a.stem === b.stem;
    const shared = a.opts.filter((o) => o && b.opts.includes(o)).length;
    const all = a.opts.length > 0 && shared === a.opts.length && a.opts.length === b.opts.length;
    const j = sameStem ? 1 : jaccard(a.grams, b.grams);
    if (sameStem || (j >= 0.85 && shared >= 3) || (j >= 0.5 && all))
        return { kind: "near", text: sameStem ? "same text, different options" : `similar text, ${shared} options in common` };
    if (j >= 0.8)
        return { kind: "template", text: "very similar wording with different numbers or options" };
    return null;
}
const MAX_HINTS = 6;
/**
 * Duplicates across the bank.
 * - Exact: the same question text and the same set of options (in any order). One copy is kept: a published one
 *   before a draft, then one with no other finding, then the oldest. The others get a finding: replace.
 * - Near: very similar text (character trigrams, 0.85 or more) and at least three options in common, or the same
 *   text with different options. These are hints for the AI to judge, not findings.
 * items: [{number, row, auto}] in audit order. Returns {findings: Map(number -> finding), hints: Map(number -> [text])}.
 */
export function duplicateFindings(items) {
    const findings = new Map();
    const hints = new Map();
    const hint = (n, text) => {
        const list = hints.get(n) ?? hints.set(n, []).get(n);
        if (list.length < MAX_HINTS)
            list.push(text);
    };
    const keyed = items.map((it) => {
        const stem = normal(it.row.content);
        const opts = options(it.row).map((o) => normal(optionText(o))).sort();
        return { it, stem, opts, exact: `${stem}\u0000${opts.join("\u0001")}`, grams: trigrams(stem) };
    });
    const groups = new Map();
    for (const k of keyed) {
        if (!k.stem || k.it.row.has_parts)
            continue;
        (groups.get(k.exact) ?? groups.set(k.exact, []).get(k.exact)).push(k);
    }
    for (const group of groups.values()) {
        if (group.length < 2)
            continue;
        const ranked = [...group].sort((a, b) => {
            const pub = (x) => (x.it.row.status === "published" ? 0 : 1);
            const clean = (x) => (x.it.auto.length ? 1 : 0);
            return pub(a) - pub(b) || clean(a) - clean(b) || String(a.it.row.created_at).localeCompare(String(b.it.row.created_at)) || a.it.number - b.it.number;
        });
        const keep = ranked[0].it;
        for (const k of ranked.slice(1))
            findings.set(k.it.number, finding("Duplicate Question", "major", `it is an exact copy of Q${keep.number} [${keep.row.id}], which is kept`, "replace"));
    }
    // Near duplicates: compare within a sub-module (and the whole bank for very short banks) to keep it fast.
    const bySub = new Map();
    for (const k of keyed) {
        if (!k.stem || k.it.row.has_parts)
            continue;
        const sub = String(k.it.row.sub_module_id ?? "");
        (bySub.get(sub) ?? bySub.set(sub, []).get(sub)).push(k);
    }
    for (const list of bySub.values()) {
        for (let i = 0; i < list.length; i++) {
            for (let j = i + 1; j < list.length; j++) {
                const a = list[i];
                const b = list[j];
                if (a.exact === b.exact)
                    continue;
                const like = likeness(a, b);
                if (!like)
                    continue;
                if (like.kind === "near") {
                    hint(b.it.number, `possible duplicate of Q${a.it.number} [${a.it.row.id}] (${like.text}): judge whether it tests the same thing in the same way; if so, it is a Duplicate Question to replace`);
                    hint(a.it.number, `possible duplicate of Q${b.it.number} [${b.it.row.id}]: see that question`);
                }
                else
                    hint(b.it.number, `possible repeated template of Q${a.it.number} [${a.it.row.id}] (${like.text}): if the sub-module's questions keep repeating one template, it is a Repeated Question Template`);
            }
        }
    }
    return { findings, hints };
}
/**
 * The duplicates of one question among others (for a question checked again, or a new replacement): an exact copy
 * (same text and options) is a finding when the other copy is the one to keep; a near copy is a hint.
 * strict: every copy, exact or near, is a finding (a new replacement must not repeat any question).
 */
export function duplicatesOf(target, others, strict = false) {
    const key = (row) => {
        const stem = normal(row.content);
        const opts = options(row).map((o) => normal(optionText(o))).sort();
        return { stem, opts, exact: `${stem}\u0000${opts.join("\u0001")}`, grams: trigrams(stem) };
    };
    const t = key(target.row);
    const hints = [];
    let found = null;
    if (!t.stem || target.row.has_parts)
        return { finding: null, hints };
    const pub = (it) => (it.row.status === "published" ? 0 : 1);
    for (const other of others) {
        if (other.row.has_parts || other.number === target.number)
            continue;
        const o = key(other.row);
        if (!o.stem)
            continue;
        if (o.exact === t.exact) {
            const keepOther = strict || pub(other) < pub(target) || (pub(other) === pub(target) && String(other.row.created_at) <= String(target.row.created_at));
            if (keepOther && !found)
                found = finding("Duplicate Question", "major", `it is an exact copy of Q${other.number} [${other.row.id}]${strict ? "" : ", which is kept"}`, "replace");
            continue;
        }
        if (String(other.row.sub_module_id ?? "") !== String(target.row.sub_module_id ?? "") && !strict)
            continue;
        const like = likeness(o, t);
        if (!like || hints.length >= MAX_HINTS)
            continue;
        if (like.kind === "near" && strict && !found)
            found = finding("Duplicate Question", "major", `it nearly repeats Q${other.number} [${other.row.id}] (${like.text})`, "replace");
        else if (like.kind === "near")
            hints.push(`possible duplicate of Q${other.number} [${other.row.id}] (${like.text}): judge whether it tests the same thing in the same way; if so, it is a Duplicate Question to replace`);
        else
            hints.push(`possible repeated template of Q${other.number} [${other.row.id}] (${like.text}): judge whether it only changes the numbers of the same question`);
    }
    return { finding: found, hints };
}
/** Words a replacement must not have as an option. */
const BANNED_OPTIONS = /^(all|none|both|neither) (of the above|of these|a and b|of them)\b|^(all|none) of the (above|options)/i;
/** Text that says where a question came from, which a student must never see. */
const SOURCE_WORDS = /\b(save ?my ?exams|source (pdf|document|text)|the (pdf|resource|document) (says|states|shows)|critical thinking|quality assurance|replacement question|original question)\b/i;
/** LaTeX or dollar maths, which replacements do not use: maths is written in Unicode (x², √, ×, ÷, π, ≤). */
const LATEX = /\$|\\[()[\]]|\\[a-zA-Z]+/;
/**
 * Everything a replacement MCQ must meet besides the checks every question gets: four distinct options with one key
 * (every correct one for multi-select), the team's explanation format, Unicode maths, no source words. [] when it is right.
 */
export function replacementProblems(row) {
    const problems = [];
    const opts = options(row).map(optionText);
    const key = keyOf(row);
    const multi = row.question_type === "multi_select";
    const letter = (i) => String.fromCharCode(65 + i);
    if (opts.length !== 4)
        problems.push(`it needs exactly four options (A–D); it has ${opts.length}`);
    opts.forEach((o, i) => {
        if (BANNED_OPTIONS.test(o))
            problems.push(`option ${letter(i)} is "${o.slice(0, 40)}": no "All/None of the above" style options`);
    });
    if (!multi && key.length !== 1)
        problems.push("it needs exactly one correct option");
    if (multi && key.length < 2)
        problems.push("a multi-select question needs at least two correct options");
    for (const [field, text] of [["title", row.title], ["question text", row.content], ["explanation", row.explanation], ...opts.map((o, i) => [`option ${letter(i)}`, o])]) {
        if (LATEX.test(String(text ?? "")))
            problems.push(`the ${field} has LaTeX or a dollar sign: write maths in Unicode (x², √, ×, ÷, π, ≤, ½) and money as "USD 5"`);
        if (SOURCE_WORDS.test(String(text ?? "")))
            problems.push(`the ${field} mentions where it came from (a source, the QA or "critical thinking"); a student must not see that`);
    }
    if (!String(row.title ?? "").trim())
        problems.push("it needs a short title");
    const correctText = key.map((k) => opts[k]).filter(Boolean);
    if (correctText.some((t) => t.length > 3 && normal(row.title).includes(normal(t))))
        problems.push("the title gives the answer away");
    const lines = String(row.explanation ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const steps = lines.filter((l) => /^Step \d+:/.test(l)).length;
    const need = { easy: 1, medium: 2, hard: 3 }[String(row.difficulty)] ?? 1;
    if (!lines.length || !/^Step 1:/.test(lines[0]))
        problems.push('the explanation must start with "Step 1: ..."');
    if (steps < need)
        problems.push(`${row.difficulty === "easy" ? "an" : "a"} ${row.difficulty} question's explanation needs at least ${need} step${need === 1 ? "" : "s"} ("Step 1:", "Step 2:", ...); it has ${steps}`);
    const why = lines.findIndex((l) => /^Why other options are incorrect:?$/i.test(l));
    if (why < 0)
        problems.push('the explanation needs the line "Why other options are incorrect:"');
    const wrong = opts.map((_, i) => i).filter((i) => !key.includes(i));
    const reasons = lines.map((l) => /^Option ([A-D]) is incorrect because\b/.exec(l)?.[1]).filter(Boolean);
    const wanted = wrong.map(letter);
    if (reasons.join("") !== wanted.join(""))
        problems.push(`after "Why other options are incorrect:", give one line per wrong option in letter order: ${wanted.map((l) => `"Option ${l} is incorrect because ..."`).join(", ")}`);
    const last = lines.at(-1) ?? "";
    const keyLetters = key.map(letter);
    const final = multi
        ? new RegExp(`^Therefore, the correct answers are ${keyLetters.join(",? (?:and )?")}\\.`)
        : new RegExp(`^Therefore, the correct answer is ${keyLetters[0] ?? "?"}\\.`);
    if (!final.test(last))
        problems.push(multi ? `the last line must be "Therefore, the correct answers are ${keyLetters.join(" and ")}. <their exact texts>"` : `the last line must be "Therefore, the correct answer is ${keyLetters[0] ?? "?"}. <exact text of option ${keyLetters[0] ?? "?"}>"`);
    else if (correctText.some((t) => !normal(last).includes(normal(t))))
        problems.push("the last line must end with the exact text of the correct option");
    return problems;
}
/** A hint, not a finding: the text points at a picture or table the question does not have. */
export function missingVisualHint(row) {
    if (row.image_url || row.has_parts)
        return null;
    const texts = [row.content, ...options(row).map(optionText)];
    if (texts.some((t) => hasMarkdownTable(t)))
        return null;
    return /\b(diagram|figure|fig\.|graph|chart|image|picture|photograph|table|map)\b[^.?!]{0,40}\b(below|above|shows|shown|opposite)\b|\b(shown|below|above)\b[^.?!]{0,20}\b(diagram|figure|graph|chart|image|picture|table)\b/i.test(texts.join(" "))
        ? "the text refers to a picture or table, but the question has neither: if a student needs it to answer, it is Missing Content"
        : null;
}
