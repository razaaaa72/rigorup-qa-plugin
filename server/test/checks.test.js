// The checks made in code on every question, the Excel writer, and the guidance. Runs offline.
// Run from the repository root: node --test server/test/
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { skillMarkdown } from "../dist/guidance.js";
import { decisionText } from "../dist/qa/audit.js";
import { autoFindings, courseIndex, duplicateFindings, replacementProblems, tagProblems, teamTags } from "../dist/qa/checks.js";
import { formatProblems } from "../dist/qa/math.js";
import { readXlsx, writeVerifiedXlsx } from "../dist/qa/xlsx.js";

const TREE = { course_id: "c", course_name: "C", modules: [{ id: "m1", title: "M", sub_modules: [{ id: "s1", title: "Air Pollution", micro_modules: [{ id: "mm1", title: "Gases" }] }, { id: "s2", title: "Photosynthesis", micro_modules: [] }] }, { id: "m2", title: "N", sub_modules: [] }] };
const index = courseIndex(TREE);
const row = (over = {}) => ({ id: "x", question_type: "multiple_choice", difficulty: "easy", module_id: "m1", sub_module_id: "s1", tags_jsonb: ["air pollution", "airpollution"], content: "Which gas causes acid rain?", answer_options: [{ text: "sulfur dioxide" }, { text: "argon" }, { text: "helium" }, { text: "neon" }], correct_answers: [0], explanation: "Sulfur dioxide dissolves in rain water.", ...over });

test("maths is checked as the dashboard renders it: KaTeX errors, raw LaTeX, unclosed maths, literal \\n, broken tables", () => {
    assert.deepEqual(formatProblems("Find \\(x^2\\) when x = 3.", "q"), []);
    assert.deepEqual(formatProblems("It costs $5 and $10.", "q"), [], "two prices are not maths");
    assert.deepEqual(formatProblems("$speed = d / t$", "q"), []);
    assert.equal(formatProblems("\\(\\frac{1}{\\)", "q").length, 1);
    assert.match(formatProblems("Use \\frac{1}{2} here", "q")[0], /outside/);
    assert.match(formatProblems("Line one\\nLine two", "q")[0], /\\n/);
    assert.equal(formatProblems("Start \\( x + 1", "q").length, 1);
    assert.equal(formatProblems("| a | b |\n| --- | --- |\n| 1 | 2 | 3 |", "q").length, 1);
});

test("code findings: structure, key, explanation, topic and tags, each with how it is put right", () => {
    assert.deepEqual(autoFindings(row(), index), []);
    const three = autoFindings(row({ answer_options: [{ text: "a" }, { text: "b" }, { text: "a" }] }), index);
    assert.ok(three.some((f) => /3 options/.test(f.issue) && f.fix === "ai"));
    assert.ok(three.some((f) => /are the same/.test(f.issue)));
    assert.ok(autoFindings(row({ correct_answers: [] }), index).some((f) => f.category === "Incorrect Answer" && f.severity === "critical"));
    assert.ok(autoFindings(row({ correct_answers: [0, 1] }), index).some((f) => /2 correct options/.test(f.issue)));
    assert.ok(autoFindings(row({ explanation: "" }), index).some((f) => /no explanation/.test(f.issue)));
    assert.ok(autoFindings(row({ module_id: "m2" }), index).some((f) => f.fix === "auto" && /module/.test(f.issue)));
    assert.ok(autoFindings(row({ micro_module_id: "nope" }), index).some((f) => /micro-module/.test(f.issue)));
    assert.ok(autoFindings(row({ sub_module_id: null }), index).some((f) => /no sub-module/.test(f.issue)));
});

test("tags follow the team's rules and keep a question's other tags", () => {
    assert.deepEqual(tagProblems(row(), index), []);
    const wrong = row({ tags_jsonb: ["photosynthesis", "May/June", "2024", "openendedquestion"], content: "| a | b |\n| --- | --- |\n| 1 | 2 |", image_url: "https://x/y.png" });
    const problems = tagProblems(wrong, index).join("; ");
    assert.match(problems, /lacks its sub-module tag/);
    assert.match(problems, /another sub-module/);
    assert.match(problems, /table/);
    assert.match(problems, /picture/);
    assert.match(problems, /openendedquestion/);
    assert.deepEqual(teamTags(wrong, index), ["air pollution", "airpollution", "table", "tablebasedquestion", "image", "imagebasedquestion", "May/June", "2024"]);
});

test("a question copied from a past paper keeps its paper's details only; a new one gets its sub-module's tags", () => {
    const copied = row({ tags_jsonb: ["May/June", "2024", "Paper 2", "0610/22"] });
    assert.deepEqual(tagProblems(copied, index), []);
    assert.deepEqual(teamTags(copied, index), ["May/June", "2024", "Paper 2", "0610/22"]);
    assert.deepEqual(tagProblems({ ...copied, tags_jsonb: [...copied.tags_jsonb, "openendedquestion"] }, index), ['a multiple-choice question has the tag "openendedquestion"']);
    assert.deepEqual(teamTags(copied, index, true), ["air pollution", "airpollution", "May/June", "2024", "Paper 2", "0610/22"]);
    assert.match(tagProblems(row({ tags_jsonb: ["air pollution"] }), index).join(), /lacks its sub-module tag \("airpollution"\)/);
});

test("an exact copy keeps the published one; a near copy is a hint for the AI", () => {
    const items = [
        { number: 1, row: row({ id: "a", status: "draft", created_at: "1" }), auto: [] },
        { number: 2, row: row({ id: "b", status: "published", created_at: "2", answer_options: [{ text: "neon" }, { text: "argon" }, { text: "helium" }, { text: "sulfur dioxide" }] }), auto: [] },
        { number: 3, row: row({ id: "c", content: "Which gas is the main cause of acid rain?" }), auto: [] },
    ];
    const { findings, hints } = duplicateFindings(items);
    assert.equal(findings.get(1)?.category, "Duplicate Question", "the draft copy goes");
    assert.ok(!findings.has(2));
    assert.ok((hints.get(3) ?? []).some((h) => /possible duplicate/.test(h)));
});

test("a replacement must meet the team's format: four options, one key, steps, a line per wrong option, the final line", () => {
    const good = row({
        title: "Acid rain gas",
        difficulty: "medium",
        explanation: ["Step 1: Acid rain forms when gases dissolve in rain water.", "Step 2: Sulfur dioxide forms sulfurous acid.", "Why other options are incorrect:", "Option B is incorrect because argon is unreactive.", "Option C is incorrect because helium is unreactive.", "Option D is incorrect because neon is unreactive.", "Therefore, the correct answer is A. sulfur dioxide"].join("\n"),
    });
    assert.deepEqual(replacementProblems(good), []);
    assert.ok(replacementProblems({ ...good, answer_options: [...good.answer_options.slice(0, 3), { text: "None of the above" }] }).some((p) => /All\/None/.test(p)));
    assert.ok(replacementProblems({ ...good, content: "What is \\(x^2\\)?" }).some((p) => /LaTeX/.test(p)));
    assert.ok(replacementProblems({ ...good, explanation: good.explanation.replace("Therefore, the correct answer is A.", "Therefore, the correct answer is B.") }).some((p) => /last line/.test(p)));
    assert.ok(replacementProblems({ ...good, difficulty: "hard" }).some((p) => /at least 3 steps/.test(p)));
    assert.ok(replacementProblems({ ...good, title: "Sulfur dioxide and acid rain" }).some((p) => /gives the answer away/.test(p)));
});

test("the Excel report keeps every cell as text and is read back exactly", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "rigorup-qa-xlsx-")), "r.xlsx");
    const tricky = '=SUM(A1) & <b>"x"</b>\nline 2 ✓ x² \\(\\frac{1}{2}\\)';
    const { cut } = await writeVerifiedXlsx(path, [{ name: "Flagged Questions", freeze: true, filter: true, columns: [{ header: "Sr No" }, { header: "Text" }], rows: [[1, tricky], [2, "y".repeat(40_000)]] }]);
    assert.deepEqual(cut, ["Flagged Questions!B3"]);
    const [sheet] = await readXlsx(path);
    assert.deepEqual(sheet.rows[1], [1, tricky]);
    assert.equal(sheet.rows[2][1].length, 32_767);
});

test("the skill file is written from the guidance", () => {
    const file = readFileSync(new URL("../../skills/rigorup-qa/SKILL.md", import.meta.url), "utf8");
    assert.equal(file, skillMarkdown(), "run npm run skill in server/");
});

test("the Decision column says what the reviewer decided, removals included", () => {
    const at = (value, note = "") => decisionText({ finding: { action: "fix" }, decision: { value, note } });
    assert.equal(decisionText({ finding: { action: "fix" }, decision: null }), "Pending");
    assert.equal(at("approve"), "Approved");
    assert.equal(at("replace"), "Approved: replace instead of correcting");
    assert.equal(at("remove"), "Approved: remove (delete, no replacement)");
    assert.equal(at("reject", "the board's own wording"), "Rejected (kept as it is): the board's own wording");
});
