// The whole QA of a course, end to end, against a fake Rigorup: audit, report, decisions, fixes, replacements,
// finish. Runs offline. Run from the repository root: node --test server/test/
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { loadAudit } from "../dist/qa/state.js";
import { readXlsx } from "../dist/qa/xlsx.js";
import { connect, fakeContext, fakeRigorup, letterFor, STORAGE } from "./fake.js";

const C = "11111111-1111-4111-8111-111111111111";
const TREE = {
    course_id: C,
    course_name: "Cambridge IGCSE Physics (0625)",
    modules: [
        {
            id: "m1",
            title: "Motion, forces and energy",
            sub_modules: [
                { id: "s1", title: "Speed and Velocity", micro_modules: [{ id: "mm1", title: "Average speed" }] },
                { id: "s2", title: "Forces", micro_modules: [] },
            ],
        },
    ],
};
const SPEED_TAGS = ["speed and velocity", "speedandvelocity"];
const explain = (steps, wrong, key, keyText) => [...steps.map((s, i) => `Step ${i + 1}: ${s}`), "Why other options are incorrect:", ...wrong.map(([l, why]) => `Option ${l} is incorrect because ${why}.`), `Therefore, the correct answer is ${key}. ${keyText}`].join("\n");
const mcq = (id, over) => ({
    id,
    course_id: C,
    question_type: "multiple_choice",
    status: "published",
    difficulty: "easy",
    module_id: "m1",
    sub_module_id: "s1",
    micro_module_id: null,
    tags_jsonb: SPEED_TAGS,
    paragraph_id: null,
    image_url: null,
    created_by: "u1",
    ...over,
});
const Q1 = mcq("q1", {
    title: "Average speed of a car",
    content: "A car travels 100 m in 20 s. What is its average speed?",
    answer_options: [{ text: "2000 m/s" }, { text: "5 m/s" }, { text: "0.2 m/s" }, { text: "120 m/s" }],
    correct_answers: [1],
    explanation: explain(["Average speed = distance ÷ time = 100 ÷ 20 = 5 m/s."], [["A", "it multiplies distance by time"], ["C", "it divides time by distance"], ["D", "it adds distance and time"]], "B", "5 m/s"),
    micro_module_id: "mm1",
    created_at: "2026-01-01T00:00:01Z",
});
const QUESTIONS = [
    Q1,
    mcq("q2", {
        title: "Average speed of a runner",
        content: "A runner covers 400 m in 50 s. What is the runner's average speed?",
        answer_options: [{ text: "8 m/s" }, { text: "20000 m/s" }, { text: "0.125 m/s" }, { text: "450 m/s" }],
        correct_answers: [2],
        explanation: "Speed = time ÷ distance = 0.125 m/s.",
        created_at: "2026-01-01T00:00:02Z",
    }),
    mcq("q3", {
        title: "Half a distance",
        content: "What is \\(\\frac{1}{\\) of 10 m?",
        answer_options: [{ text: "5 m" }, { text: "2 m" }, { text: "10 m" }, { text: "20 m" }],
        correct_answers: [0],
        explanation: "Half of 10 m is 5 m.",
        created_at: "2026-01-01T00:00:03Z",
    }),
    { ...Q1, id: "q4", status: "draft", micro_module_id: null, created_at: "2026-02-01T00:00:00Z" },
    mcq("q5", {
        title: "Relativistic speed",
        content: "Using the Lorentz transformation, what is the relative speed of two rockets each moving at 0.6c towards each other?",
        answer_options: [{ text: "1.2c" }, { text: "0.88c" }, { text: "0.6c" }, { text: "0.36c" }],
        correct_answers: [1],
        explanation: "Relativistic velocity addition gives (0.6 + 0.6) ÷ (1 + 0.36) = 0.88c.",
        created_at: "2026-01-01T00:00:05Z",
    }),
    mcq("q6", {
        title: "Unit of force",
        content: "What is the SI unit of force?",
        answer_options: [{ text: "newton" }, { text: "joule" }, { text: "watt" }, { text: "pascal" }],
        correct_answers: [0],
        explanation: "Force is measured in newtons.",
        sub_module_id: "s2",
        created_at: "2026-01-01T00:00:06Z",
    }),
    {
        id: "q7",
        course_id: C,
        question_type: "open_ended",
        status: "published",
        difficulty: "medium",
        module_id: "m1",
        sub_module_id: "s2",
        tags_jsonb: ["forces"],
        title: "Newton's first law",
        content: "State Newton's first law of motion.",
        answer_options: [],
        correct_answers: [],
        explanation: "An object stays at rest or moves at constant velocity unless a resultant force acts on it.",
        created_at: "2026-01-01T00:00:07Z",
    },
    {
        id: "q8",
        course_id: C,
        question_type: "composite",
        status: "published",
        module_id: "m1",
        sub_module_id: "s2",
        tags_jsonb: ["May/June", "2024", "Paper 4", "0625/42", "openendedquestion"],
        title: "Forces on a trolley",
        content: "A trolley is pulled along a bench.",
        answer_options: [],
        correct_answers: [],
        created_at: "2026-01-01T00:00:08Z",
    },
    { id: "q8a", course_id: C, parent_id: "q8", root_id: "q8", label: "a", question_type: "open_ended", content: "State what is meant by a resultant force.", points: 1, image_url: `${STORAGE}/public/question-images/u1/trolley.png`, rubric: { model_answer: "The single force with the same effect as all the forces acting.", marking_scheme: [{ description: "single force with the same effect", marks: 1 }] } },
];
const TESTS = [
    {
        id: "t1",
        course_id: C,
        description: "Easy - Speed and Velocity - Sub Module",
        type: "focused",
        status: "published",
        time_limit_minutes: 5,
        metadata: {},
        test_data: { version: 2, questionOrder: ["q1", "q2", "q4"], questionAssignments: { mm1: ["q1"], s1: ["q2", "q4"] }, nodeMetadata: {}, totalMarks: 3, analytics: { questionCount: 3, difficultyDistribution: { easy: 3, medium: 0, hard: 0 } } },
    },
    {
        id: "t2",
        course_id: C,
        description: "Practice Paper 1 (P2)",
        type: "comprehensive",
        status: "published",
        time_limit_minutes: 60,
        metadata: {},
        test_data: { version: 2, questionOrder: ["q5", "q6"], questionAssignments: { s1: ["q5"], s2: ["q6"] }, nodeMetadata: {}, totalMarks: 2, analytics: { questionCount: 2, difficultyDistribution: { easy: 2, medium: 0, hard: 0 } } },
    },
];
const POINT = "1.2 Motion: define speed as distance travelled per unit time and calculate average speed";
const FORCE_POINT = "1.5.1 Effects of forces: know that force is measured in newtons";

test("a course goes through the whole QA, and only approved, checked changes reach Rigorup", async () => {
    const { api, db, stamp } = fakeRigorup({ tree: TREE, questions: QUESTIONS, tests: TESTS });
    const ctx = fakeContext(api);
    const { call } = await connect(ctx);
    const state = async () => loadAudit(ctx.config.stateDir, code);
    const num = async (id) => (await state()).items.find((it) => it.id === id && it.active !== false)?.number;

    // 1. Start: every question loaded and checked in code; nothing changes in Rigorup.
    const start = await call("start_audit", { course: "IGCSE Physics" });
    assert.ok(!start.isError, start.text);
    const code = /Audit (qa-[0-9a-f]{6}) started/.exec(start.text)?.[1];
    assert.ok(code, start.text);
    assert.match(start.text, /8 questions: 5 multiple choice|8 questions: 6 multiple choice/);
    assert.match(start.text, /Duplicate Question/);
    assert.match(start.text, /Formatting \/ KaTeX Error/);
    const again = await call("start_audit", { course: C });
    assert.ok(again.isError, "a second audit of the same course is refused while one is open");
    assert.match(again.text, new RegExp(code));

    // 2. Blind: no keys, no explanations, new letters.
    const page = await call("audit_questions", { code });
    assert.ok(!page.isError, page.text);
    assert.doesNotMatch(page.text, /answer key|Explanation:|Therefore, the correct answer/);
    assert.equal(page.images.length, 1, "the part's picture is shown");
    const n = {};
    for (const q of QUESTIONS.filter((q) => !q.parent_id))
        n[q.id] = await num(q.id);
    assert.ok(Object.values(n).every(Boolean));
    assert.ok(n.q2 < n.q1, "questions are in course-tree order: sub-module before its micro-module");
    const pick = (id, text) => ({ number: n[id], choice: letterFor(page.text, n[id], text) });
    const early = await call("submit_answers", { code, answers: [{ number: 999, choice: "P" }] });
    assert.match(early.text, /Q999: not a question/);
    const answers = await call("submit_answers", {
        code,
        answers: [
            pick("q1", "5 m/s"),
            pick("q2", "8 m/s"),
            pick("q3", "5 m"),
            pick("q4", "5 m/s"),
            pick("q5", "0.88c"),
            pick("q6", "newton"),
            { number: n.q7, answer: "An object stays at rest or at constant velocity unless acted on by a resultant force." },
            { number: n.q8, answer: "(a) the single force that has the same effect as all the forces" },
        ],
    });
    assert.ok(!answers.isError, answers.text);
    assert.match(answers.text, /Recorded 8 answers/);
    assert.match(answers.text, /DIFFERS from the answer key/, "the wrong key of q2 is caught by the blind answer");
    assert.match(answers.text, /✓ answer key/);

    // 3. Full checks: rules enforced in code.
    const refused = await call("submit_checks", {
        code,
        checks: [
            { number: n.q1, syllabus: "in", issues: [] },
            { number: n.q2, syllabus: "in", syllabus_point: POINT, issues: [] },
            { number: n.q3, syllabus: "in", syllabus_point: POINT, issues: [], action: "fix", correction: { explanation: "Step 1: Half of 10 m is 5 m." } },
            { number: n.q4, syllabus: "in", syllabus_point: POINT, issues: [], action: "fix", correction: {} },
        ],
    });
    assert.match(refused.text, /Accepted 0 checks/);
    assert.match(refused.text, /syllabus_point: quote the syllabus statement/);
    assert.match(refused.text, /differs from the key: raise the issue/);
    assert.match(refused.text, /after your correction the code still finds/);
    assert.match(refused.text, /needs action "replace"/);
    const goodExplanation = explain(["Average speed = distance ÷ time = 400 ÷ 50 = 8 m/s."], [["B", "it multiplies distance by time"], ["C", "it divides time by distance"], ["D", "it adds distance and time"]], "A", "8 m/s");
    const checks = await call("submit_checks", {
        code,
        checks: [
            { number: n.q1, syllabus: "in", syllabus_point: POINT, issues: [] },
            { number: n.q2, syllabus: "in", syllabus_point: POINT, issues: [{ category: "Incorrect Answer", severity: "critical", issue: "The key is C (0.125 m/s) but the speed is 8 m/s.", evidence: "400 m ÷ 50 s = 8 m/s, which is option A; C divides time by distance." }], action: "fix", correction: { correct: "A", explanation: goodExplanation } },
            { number: n.q3, syllabus: "in", syllabus_point: POINT, issues: [], action: "fix", correction: { content: "What is half of 10 m?" } },
            { number: n.q4, syllabus: "in", syllabus_point: POINT, issues: [], action: "replace" },
            { number: n.q5, syllabus: "out", issues: [{ category: "Out of Syllabus", severity: "critical", issue: "Relativistic velocity addition (Lorentz transformation) is not in IGCSE Physics 0625.", evidence: "The 0625 syllabus section 1.2 Motion covers speed, velocity and acceleration only; no relativity anywhere." }], action: "replace" },
            { number: n.q6, syllabus: "in", syllabus_point: FORCE_POINT, issues: [] },
            { number: n.q7, syllabus: "in", syllabus_point: "1.5.1 Effects of forces: state Newton's first law of motion", issues: [] },
            { number: n.q8, syllabus: "in", syllabus_point: "1.5.1 Effects of forces: describe resultant force", issues: [] },
        ],
    });
    assert.ok(!checks.isError, checks.text);
    assert.match(checks.text, /Accepted 8 checks: 3 with no problems, 5 with problems/);
    assert.match(checks.text, /confirm_flags/);
    const early_report = await call("decide_findings", { code, approve_all: true });
    assert.ok(early_report.isError, "decisions need the report first");

    // 4. Confirm: the AI's own problems shown again; the code's cannot be withdrawn.
    const confirm = await call("confirm_flags", { code });
    assert.match(confirm.text, /2 questions to confirm/);
    const blank = await call("write_report", { code });
    assert.ok(blank.isError, "no report while questions are not confirmed");
    const confirmed = await call("submit_confirmations", { code, confirmations: [{ number: n.q2, keep: [1] }, { number: n.q5, keep: [1] }] });
    assert.match(confirmed.text, /2 still with problems/);

    // 5. Report: written and read back, in the team's columns.
    const report = await call("write_report", { code, folder: ctx.config.stateDir });
    assert.ok(!report.isError, report.text);
    const path = /Report written and read back: (.+\.xlsx)/.exec(report.text)?.[1];
    assert.ok(path && existsSync(path), report.text);
    const sheets = await readXlsx(path);
    assert.deepEqual(sheets.map((s) => s.name), ["Flagged Questions", "Replacements", "All Questions", "Summary"]);
    const flagged = sheets[0].rows;
    assert.deepEqual(flagged[0].slice(0, 6), ["Sr No", "Q No", "Question ID", "Full Question", "Tags", "Module"]);
    assert.equal(flagged.length - 1, 5, "q2, q3, q4, q5 and q6 have problems");
    assert.deepEqual(new Set(flagged.slice(1).map((r) => r[2])), new Set(["q2", "q3", "q4", "q5", "q6"]));
    const q2row = flagged.find((r) => r[2] === "q2");
    assert.match(q2row[8], /Incorrect Answer \| Critical/);
    assert.match(q2row[10], /answer key → A/);
    assert.match(flagged.find((r) => r[2] === "q4")[8], /exact copy of Q\d+ \[q1\]/);
    assert.match(flagged.find((r) => r[2] === "q6")[10], /tags → forces/);
    assert.equal(sheets[2].rows.length - 1, 8, "every question is listed");
    assert.equal(db.calls.length, 0, "nothing changed in Rigorup yet");

    // 6. Decisions and fixes. Someone edits q6 in the meantime: it is checked again, not overwritten.
    const decided = await call("decide_findings", { code, approve_all: true });
    assert.match(decided.text, /Recorded 5 decisions/);
    db.questions.get("q6").updated_at = stamp();
    const fixes = await call("apply_fixes", { code });
    assert.ok(!fixes.isError, fixes.text);
    assert.match(fixes.text, /Fixed in place: 2 questions/);
    assert.match(fixes.text, /changed in Rigorup since the audit/);
    assert.deepEqual(db.questions.get("q2").correct_answers, [0]);
    assert.equal(db.questions.get("q2").explanation, goodExplanation);
    assert.equal(db.questions.get("q3").content, "What is half of 10 m?");
    assert.deepEqual(db.questions.get("q6").tags_jsonb, SPEED_TAGS, "q6 was not overwritten");

    // 7. Fixed questions go round the loop again.
    const round2 = await call("audit_questions", { code });
    assert.match(round2.text, /3 questions to solve/);
    const pick2 = (id, text) => ({ number: n[id], choice: letterFor(round2.text, n[id], text) });
    await call("submit_answers", { code, answers: [pick2("q2", "8 m/s"), pick2("q3", "5 m"), pick2("q6", "newton")] });
    const checks2 = await call("submit_checks", {
        code,
        checks: [
            { number: n.q2, syllabus: "in", syllabus_point: POINT, issues: [] },
            { number: n.q3, syllabus: "in", syllabus_point: POINT, issues: [] },
            { number: n.q6, syllabus: "in", syllabus_point: FORCE_POINT, issues: [] },
        ],
    });
    assert.match(checks2.text, /2 with no problems, 1 with problems/, "q6's tags are still wrong");

    // 8. Replacements: checked in code before saving.
    const s = await state();
    const sr4 = s.items[n.q4 - 1].sr;
    const sr5 = s.items[n.q5 - 1].sr;
    const bad = await call("save_replacements", {
        code,
        questions: [
            { sr: sr5, title: "Speed", content: "A cyclist rides 90 m in 30 s. What is the average speed in \\(m/s\\)?", options: ["3 m/s", "2700 m/s", "0.33 m/s", "120 m/s"], correct: "A", explanation: "It is 3 m/s.", syllabus_point: POINT },
            { sr: sr4, title: "Average speed of a car", content: Q1.content, options: ["2000 m/s", "5 m/s", "0.2 m/s", "120 m/s"], correct: "B", explanation: Q1.explanation, syllabus_point: POINT },
        ],
    });
    assert.match(bad.text, /Saved 0 replacement drafts/);
    assert.match(bad.text, /LaTeX or a dollar sign/);
    assert.match(bad.text, /Why other options are incorrect/);
    assert.match(bad.text, /exact copy of Q\d+ \[q1\]/);
    const r4 = { sr: sr4, title: "Speed of a walker", content: "A walker covers 150 m in 100 s. What is the walker's average speed?", options: ["15000 m/s", "1.5 m/s", "0.67 m/s", "250 m/s"], correct: "B", explanation: explain(["Average speed = distance ÷ time = 150 ÷ 100 = 1.5 m/s."], [["A", "it multiplies distance by time"], ["C", "it divides time by distance"], ["D", "it adds distance and time"]], "B", "1.5 m/s"), syllabus_point: POINT };
    const r5 = { sr: sr5, title: "Speed of a cyclist", content: "A cyclist rides 90 m in 30 s. What is the cyclist's average speed?", options: ["2700 m/s", "120 m/s", "3 m/s", "0.33 m/s"], correct: "C", explanation: explain(["Average speed = distance ÷ time = 90 ÷ 30 = 3 m/s."], [["A", "it multiplies distance by time"], ["B", "it adds distance and time"], ["D", "it divides time by distance"]], "C", "3 m/s"), syllabus_point: POINT };
    const saved = await call("save_replacements", { code, questions: [r4, r5] });
    assert.ok(!saved.isError, saved.text);
    assert.match(saved.text, /Saved 2 replacement drafts/);
    assert.equal(db.imports.length, 1);
    const sent = db.imports[0].questions;
    assert.deepEqual(sent.map((q) => q.tags_jsonb), [SPEED_TAGS, SPEED_TAGS], "team tags");
    assert.ok(sent.every((q) => q.sub_module_id === "s1" && q.difficulty === "easy" && q.module_id === "m1"));
    assert.equal(db.imports[0].status, "draft");

    // 9. The replacements are solved blind and checked like every other question.
    const round3 = await call("audit_questions", { code });
    assert.match(round3.text, /2 questions to solve/);
    const after = await state();
    const n4 = after.items.find((it) => it.role === "replacement" && it.replaces === n.q4).number;
    const n5 = after.items.find((it) => it.role === "replacement" && it.replaces === n.q5).number;
    await call("submit_answers", { code, answers: [{ number: n4, choice: letterFor(round3.text, n4, "1.5 m/s") }, { number: n5, choice: letterFor(round3.text, n5, "3 m/s") }] });
    const checks3 = await call("submit_checks", { code, checks: [{ number: n4, syllabus: "in", syllabus_point: POINT, issues: [] }, { number: n5, syllabus: "in", syllabus_point: POINT, issues: [] }] });
    assert.match(checks3.text, /2 with no problems/);

    // 10. q6's new finding needs a new report and decision; then it is fixed and checked again.
    const stale = await call("decide_findings", { code, approve: [after.items[n.q6 - 1].sr] });
    assert.ok(stale.isError, "a new finding needs the report written again first");
    await call("write_report", { code });
    await call("decide_findings", { code, approve: [after.items[n.q6 - 1].sr] });
    const fixes2 = await call("apply_fixes", { code });
    assert.match(fixes2.text, /Fixed in place: 1 question/);
    assert.deepEqual(db.questions.get("q6").tags_jsonb, ["forces"]);
    const round4 = await call("audit_questions", { code });
    await call("submit_answers", { code, answers: [{ number: n.q6, choice: letterFor(round4.text, n.q6, "newton") }] });
    await call("submit_checks", { code, checks: [{ number: n.q6, syllabus: "in", syllabus_point: FORCE_POINT, issues: [] }] });

    // 11. Finish, only with the reviewer's go-ahead.
    const notYet = await call("finish_audit", { code, reviewer_checked: false });
    assert.ok(notYet.isError);
    const done = await call("finish_audit", { code, reviewer_checked: true });
    assert.ok(!done.isError, done.text);
    assert.match(done.text, /Replaced: 2\. Removed: 0\./);
    assert.match(done.text, /The audit is finished/);
    assert.ok(!db.questions.has("q4") && !db.questions.has("q5"), "the old questions are deleted");
    const ids = [...db.questions.keys()].filter((k) => k.startsWith("new-"));
    const [new4, new5] = ids;
    assert.equal(db.questions.get(new4).status, "draft", "q4 was a draft, so its replacement stays a draft");
    assert.equal(db.questions.get(new5).status, "published", "q5 was published, so its replacement is published");
    assert.deepEqual(db.tests.get("t1").test_data.questionOrder, ["q1", "q2", new4]);
    assert.deepEqual(db.tests.get("t1").test_data.questionAssignments.s1, ["q2", new4]);
    assert.deepEqual(db.tests.get("t2").test_data.questionOrder, [new5, "q6"]);
    const final = await readXlsx((await state()).report_path);
    const outcomes = final[0].rows.slice(1).map((r) => `${r[2]}: ${r[12]}`);
    assert.ok(outcomes.some((o) => /^q4: Replaced by/.test(o)), outcomes.join("\n"));
    assert.ok(outcomes.some((o) => /^q2: Fixed in place and checked again/.test(o)), outcomes.join("\n"));
    const status = await call("audit_status", { code });
    assert.match(status.text, /the audit is finished/);
});

test("a question the reviewer rejects stays as it is, and a removal deletes it and takes it out of its tests", async () => {
    const { api, db } = fakeRigorup({ tree: TREE, questions: QUESTIONS.filter((q) => ["q1", "q4", "q8", "q8a"].includes(q.id)), tests: [{ ...TESTS[0], test_data: { ...TESTS[0].test_data, questionOrder: ["q1", "q4", "q8"], questionAssignments: { mm1: ["q1"], s1: ["q4"], s2: ["q8"] } } }] });
    const ctx = fakeContext(api);
    const { call } = await connect(ctx);
    const start = await call("start_audit", { course: C });
    const code = /Audit (qa-[0-9a-f]{6})/.exec(start.text)[1];
    const page = await call("audit_questions", { code });
    const s = await loadAudit(ctx.config.stateDir, code);
    const n = Object.fromEntries(s.items.map((it) => [it.id, it.number]));
    await call("submit_answers", { code, answers: [{ number: n.q1, choice: letterFor(page.text, n.q1, "5 m/s") }, { number: n.q4, choice: letterFor(page.text, n.q4, "5 m/s") }, { number: n.q8, answer: "(a) the single force with the same effect" }] });
    const checked = await call("submit_checks", {
        code,
        checks: [
            { number: n.q1, syllabus: "in", syllabus_point: POINT, issues: [] },
            { number: n.q4, syllabus: "in", syllabus_point: POINT, issues: [], action: "remove" },
            { number: n.q8, syllabus: "in", syllabus_point: "1.5.1 Effects of forces: resultant force", issues: [{ category: "Incorrect Solution / Explanation", severity: "minor", issue: "The model answer for (a) omits 'resultant'.", evidence: "Mark scheme: single force with the same effect; model answer should say the resultant force." }], action: "edit" },
        ],
    });
    assert.match(checked.text, /correction_text/, "an edit needs the exact change");
    await call("submit_checks", { code, checks: [{ number: n.q8, syllabus: "in", syllabus_point: "1.5.1 Effects of forces: resultant force", issues: [{ category: "Incorrect Solution / Explanation", severity: "minor", issue: "The model answer for (a) omits 'resultant'.", evidence: "Mark scheme: single force with the same effect; model answer should say the resultant force.", correction_text: "(a) model answer: the resultant force is the single force with the same effect as all the forces acting" }], action: "edit" }] });
    await call("confirm_flags", { code });
    await call("submit_confirmations", { code, confirmations: [{ number: n.q8, keep: [1] }] });
    await call("write_report", { code, folder: ctx.config.stateDir });
    const state = await loadAudit(ctx.config.stateDir, code);
    const sr = (id) => state.items.find((it) => it.id === id).sr;
    const decided = await call("decide_findings", { code, approve: [sr("q4")], reject: [{ sr: sr("q8"), reason: "the mark scheme wording is the board's own" }] });
    assert.ok(!decided.isError, decided.text);
    const done = await call("finish_audit", { code, reviewer_checked: true });
    assert.match(done.text, /Removed: 1/);
    assert.ok(!db.questions.has("q4"));
    assert.ok(db.questions.has("q8"), "the rejected row is kept");
    assert.deepEqual(db.tests.get("t1").test_data.questionOrder, ["q1", "q8"]);
    assert.equal(db.tests.get("t1").test_data.analytics.questionCount, 2);
    assert.match(done.text, /The audit is finished/);
});

test("the reviewer can remove a row the AI would correct: the report says so, and the question leaves Rigorup and its tests", async () => {
    const { api, db } = fakeRigorup({ tree: TREE, questions: QUESTIONS.filter((q) => ["q1", "q2"].includes(q.id)), tests: [{ ...TESTS[0], test_data: { ...TESTS[0].test_data, questionOrder: ["q1", "q2"], questionAssignments: { mm1: ["q1"], s1: ["q2"] }, analytics: { questionCount: 2, difficultyDistribution: { easy: 2, medium: 0, hard: 0 } } } }] });
    const ctx = fakeContext(api);
    const { call } = await connect(ctx);
    const start = await call("start_audit", { course: C });
    const code = /Audit (qa-[0-9a-f]{6})/.exec(start.text)[1];
    const page = await call("audit_questions", { code });
    const s = await loadAudit(ctx.config.stateDir, code);
    const n = Object.fromEntries(s.items.map((it) => [it.id, it.number]));
    const answered = await call("submit_answers", { code, answers: [{ number: n.q1, choice: letterFor(page.text, n.q1, "5 m/s") }, { number: n.q2, choice: letterFor(page.text, n.q2, "8 m/s") }] });
    assert.match(answered.text, /DIFFERS from the answer key/);
    const fixed = explain(["Average speed = distance ÷ time = 400 ÷ 50 = 8 m/s."], [["B", "it multiplies distance by time"], ["C", "it divides time by distance"], ["D", "it adds distance and time"]], "A", "8 m/s");
    await call("submit_checks", {
        code,
        checks: [
            { number: n.q1, syllabus: "in", syllabus_point: POINT, issues: [] },
            { number: n.q2, syllabus: "in", syllabus_point: POINT, issues: [{ category: "Incorrect Answer", severity: "critical", issue: "The key is C (0.125 m/s) but the speed is 8 m/s.", evidence: "400 m ÷ 50 s = 8 m/s, which is option A; C divides time by distance." }], action: "fix", correction: { correct: "A", explanation: fixed } },
        ],
    });
    await call("confirm_flags", { code });
    await call("submit_confirmations", { code, confirmations: [{ number: n.q2, keep: [1] }] });
    await call("write_report", { code, folder: ctx.config.stateDir });
    const sr = (await loadAudit(ctx.config.stateDir, code)).items.find((it) => it.id === "q2").sr;
    const decided = await call("decide_findings", { code, remove: [sr] });
    assert.ok(!decided.isError, decided.text);
    const notFixed = await call("apply_fixes", { code });
    assert.match(notFixed.text, /Fixed in place: 0 questions/, "a removal is not corrected first");
    assert.ok(db.questions.has("q2"));
    const done = await call("finish_audit", { code, reviewer_checked: true });
    assert.match(done.text, /Removed: 1/);
    assert.ok(!db.questions.has("q2"));
    assert.deepEqual(db.tests.get("t1").test_data.questionOrder, ["q1"]);
    const final = await readXlsx((await loadAudit(ctx.config.stateDir, code)).report_path);
    const row = final[0].rows.find((r) => r[2] === "q2");
    assert.equal(row[11], "Approved: remove (delete, no replacement)");
    assert.match(row[12], /^Removed \(deleted\) and taken out of 1 test/);
});
