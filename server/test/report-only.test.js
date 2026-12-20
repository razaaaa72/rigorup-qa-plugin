// The user-facing QA result is one read-only workbook with one row per question that has an error.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";
import { ApiClient } from "../dist/api/client.js";
import { CATEGORIES } from "../dist/qa/checks.js";
import { readXlsx } from "../dist/qa/xlsx.js";
import { connect, fakeContext, fakeRigorup, letterFor } from "./fake.js";

const COURSE = "11111111-1111-4111-8111-111111111111";
const TREE = {
    course_id: COURSE,
    course_name: "Cambridge IGCSE Biology (0610)",
    modules: [{
        id: "m1",
        title: "Organisms",
        sub_modules: [{
            id: "s1",
            title: "Cells",
            micro_modules: [{ id: "mm1", title: "Cell structures" }],
        }],
    }],
};
const QUESTION = {
    id: "q1",
    course_id: COURSE,
    question_type: "multiple_choice",
    status: "published",
    difficulty: "easy",
    module_id: "m1",
    sub_module_id: "s1",
    micro_module_id: "mm1",
    tags_jsonb: [],
    content: "Which cell structure contains the genetic material?",
    answer_options: [{ text: "Nucleus" }, { text: "Cell wall" }, { text: "Vacuole" }, { text: "Ribosome" }],
    correct_answers: [0],
    explanation: "The nucleus contains the genetic material.",
    created_at: "2026-01-01T00:00:01Z",
};

test("the audit accepts exactly the 20 requested error categories", () => {
    assert.deepEqual(CATEGORIES, [
        "Syllabus misalignment",
        "Course mismatch",
        "Incorrect mapping",
        "Incorrect answer",
        "Explanation errors",
        "Answer–solution mismatch",
        "KaTeX/LaTeX errors",
        "Image/diagram errors",
        "Duplicate questions",
        "Ambiguous questions",
        "Option errors",
        "Difficulty mismatch",
        "Metadata errors",
        "Grammar errors",
        "Incomplete questions",
        "Calculation errors",
        "Exam pattern mismatch",
        "Poor-quality questions",
        "Formatting errors",
        "Marking errors",
    ]);
});

test("a completed audit produces one six-column error sheet without answer options", async () => {
    const { api, db } = fakeRigorup({ tree: TREE, questions: [QUESTION] });
    const ctx = fakeContext(api);
    const { call } = await connect(ctx);

    const start = await call("start_audit", { course: COURSE });
    assert.ok(!start.isError, start.text);
    const code = /Audit (qa-[0-9a-f]{6}) started/.exec(start.text)?.[1];
    assert.ok(code, start.text);

    const page = await call("audit_questions", { code });
    assert.ok(!page.isError, page.text);
    const answer = await call("submit_answers", {
        code,
        answers: [{ number: 1, choice: letterFor(page.text, 1, "Nucleus") }],
    });
    assert.ok(!answer.isError, answer.text);
    const checked = await call("submit_checks", {
        code,
        checks: [{
            number: 1,
            syllabus: "in",
            syllabus_point: "2.1 Cell structure and organisation",
            issues: [],
        }],
    });
    assert.match(checked.text, /Accepted 1 check/, checked.text);

    const report = await call("write_report", { code, folder: ctx.config.stateDir });
    assert.ok(!report.isError, report.text);
    const path = /Report written and read back: (.+\.xlsx)/.exec(report.text)?.[1];
    assert.ok(path && existsSync(path), report.text);
    const sheets = await readXlsx(path);

    assert.deepEqual(sheets.map((sheet) => sheet.name), ["Error Questions"]);
    assert.deepEqual(sheets[0].rows[0], [
        "Sr No.",
        "Question ID",
        "Question (no options)",
        "Tags",
        "Module & Sub-module",
        "Reason of Error",
    ]);
    assert.equal(sheets[0].rows.length, 2, "only the question with a code finding is listed");
    assert.equal(sheets[0].rows[1][1], "q1");
    assert.equal(sheets[0].rows[1][2], QUESTION.content);
    assert.doesNotMatch(sheets[0].rows[1][2], /Nucleus|Cell wall|Vacuole|Ribosome/);
    assert.equal(sheets[0].rows[1][4], "Organisms > Cells");
    assert.match(sheets[0].rows[1][5], /Metadata errors/);
    assert.equal(db.calls.length, 0, "an audit never changes questions or tests");
    const nextAudit = await call("start_audit", { course: COURSE });
    assert.ok(!nextAudit.isError, nextAudit.text);
});

test("AI findings go straight into the error sheet without a confirmation or correction step", async () => {
    const { api } = fakeRigorup({ tree: TREE, questions: [QUESTION] });
    const ctx = fakeContext(api);
    const { call } = await connect(ctx);
    const start = await call("start_audit", { course: COURSE });
    const code = /Audit (qa-[0-9a-f]{6}) started/.exec(start.text)?.[1];
    assert.ok(code, start.text);
    const page = await call("audit_questions", { code });
    const answer = await call("submit_answers", {
        code,
        answers: [{ number: 1, choice: letterFor(page.text, 1, "Nucleus") }],
    });
    assert.ok(!answer.isError, answer.text);

    const checked = await call("submit_checks", {
        code,
        checks: [{
            number: 1,
            syllabus: "in",
            syllabus_point: "2.1 Cell structure and organisation",
            issues: [{
                category: "Explanation errors",
                severity: "major",
                issue: "The explanation does not explain why the nucleus contains genetic material.",
                evidence: "The explanation only repeats the answer and gives no supporting reasoning.",
            }],
        }],
    });
    assert.match(checked.text, /Accepted 1 check/, checked.text);

    const report = await call("write_report", { code, folder: ctx.config.stateDir });
    assert.ok(!report.isError, report.text);
    const path = /Report written and read back: (.+\.xlsx)/.exec(report.text)?.[1];
    assert.ok(path && existsSync(path), report.text);
    const sheets = await readXlsx(path);
    assert.equal(sheets[0].rows.length, 2);
    assert.match(sheets[0].rows[1][5], /Explanation errors/);
});

test("the QA prompt offers a single read-only audit and no correction or test-repair tools", async () => {
    const { api } = fakeRigorup({ tree: TREE, questions: [QUESTION] });
    const { client } = await connect(fakeContext(api));
    const tools = await client.listTools();
    const names = tools.tools.map((tool) => tool.name);
    for (const removed of [
        "confirm_flags",
        "submit_confirmations",
        "decide_findings",
        "apply_fixes",
        "save_replacements",
        "finish_audit",
        "check_tests",
        "recheck_questions",
        "draw_picture",
        "get_question",
        "fix_question",
    ])
        assert.ok(!names.includes(removed), `${removed} must not be available`);
    for (const retained of ["start_audit", "audit_questions", "submit_answers", "submit_checks", "write_report"])
        assert.ok(names.includes(retained), `${retained} is needed to complete the audit`);

    const prompt = await client.getPrompt({ name: "qa_course", arguments: { course: "Cambridge IGCSE Biology (0610)" } });
    const text = prompt.messages.map((m) => m.content.text).join("\n");
    assert.match(text, /one Excel/i);
    assert.doesNotMatch(text, /approve|replace|remove|fix the questions|check_tests|repair the course's tests/i);
});

test("each audit pass handles up to 20 questions without skipping any", async () => {
    const questions = Array.from({ length: 21 }, (_, i) => ({
        ...QUESTION,
        id: `q${i + 1}`,
        content: `Which cell structure contains the genetic material in example ${i + 1}?`,
        created_at: `2026-01-01T00:00:${String(i + 1).padStart(2, "0")}Z`,
    }));
    const { api } = fakeRigorup({ tree: TREE, questions });
    const { call } = await connect(fakeContext(api));
    const start = await call("start_audit", { course: COURSE });
    const code = /Audit (qa-[0-9a-f]{6}) started/.exec(start.text)?.[1];
    assert.ok(code, start.text);

    const firstPage = await call("audit_questions", { code });
    assert.match(firstPage.text, /20 questions to solve \(21 left/);
    assert.equal((firstPage.text.match(/^Q\d+\./gm) ?? []).length, 20);
});

test("open-ended checks receive the course's assessment objectives and saved AO tags", async () => {
    const written = {
        ...QUESTION,
        question_type: "open_ended",
        answer_options: [],
        correct_answers: [],
        explanation: "The nucleus contains the cell's genetic material.",
        marking_scheme: [{ description: "Identifies the nucleus", marks: 1, ao: "AO1" }],
    };
    const rubric = {
        course_id: COURSE,
        exists: true,
        sections: {
            "assessment-objectives": {
                section: "assessment-objectives",
                source: "course",
                items: [{ code: "AO1", name: "Knowledge and understanding", description: "Recall and use biological facts." }],
            },
            settings: { section: "settings", board: { value: "Cambridge IGCSE", source: "course" } },
        },
    };
    const { api } = fakeRigorup({ tree: TREE, questions: [written] });
    api.getCourseRubric = async (courseId) => {
        assert.equal(courseId, COURSE);
        return rubric;
    };
    const { call } = await connect(fakeContext(api));
    const start = await call("start_audit", { course: COURSE });
    const code = /Audit (qa-[0-9a-f]{6}) started/.exec(start.text)?.[1];
    assert.ok(code, start.text);
    const blind = await call("audit_questions", { code });
    const answer = await call("submit_answers", { code, answers: [{ number: 1, answer: "The nucleus contains genetic material." }] });
    assert.ok(!answer.isError, answer.text);
    const fullReview = await call("audit_questions", { code });

    assert.match(fullReview.text, /AO1/);
    assert.match(fullReview.text, /Knowledge and understanding/);
    assert.match(fullReview.text, /mark scheme.*AO1/i);
    assert.match(fullReview.text, /Course board: Cambridge IGCSE/);
    assert.match(fullReview.text, /Course-wide difficulty distribution/);
});

test("a 500-question course completes through 20-question batches and exports every finding", async () => {
    const questions = Array.from({ length: 500 }, (_, i) => ({
        ...QUESTION,
        id: `q${i + 1}`,
        tags_jsonb: ["cells"],
        content: `Which cell structure contains the genetic material in specimen ${i + 1}?`,
        created_at: `2026-01-01T00:00:${String(i + 1).padStart(3, "0")}Z`,
    }));
    const { api, db } = fakeRigorup({ tree: TREE, questions });
    const ctx = fakeContext(api);
    const { call } = await connect(ctx);
    const start = await call("start_audit", { course: COURSE });
    assert.ok(!start.isError, start.text);
    const code = /Audit (qa-[0-9a-f]{6}) started/.exec(start.text)?.[1];
    assert.ok(code, start.text);

    const checkedNumbers = new Set();
    let blindBatches = 0;
    while (checkedNumbers.size < questions.length) {
        const blind = await call("audit_questions", { code });
        assert.ok(!blind.isError, blind.text);
        const blindNumbers = [...blind.text.matchAll(/^Q(\d+)\./gm)].map((match) => Number(match[1]));
        if (blindNumbers.length) {
            assert.ok(blindNumbers.length <= 20);
            blindBatches += 1;
            const answers = blindNumbers.map((number) => ({ number, choice: letterFor(blind.text, number, "Nucleus") }));
            const answered = await call("submit_answers", { code, answers });
            assert.ok(!answered.isError, answered.text);
            continue;
        }
        const reviewedNumbers = [...blind.text.matchAll(/^Q(\d+) \[/gm)].map((match) => Number(match[1]));
        assert.ok(reviewedNumbers.length > 0, blind.text);
        assert.ok(reviewedNumbers.length <= 20);
        const checks = reviewedNumbers.map((number) => ({
            number,
            syllabus: "in",
            syllabus_point: "2.1 Cell structure and organisation",
            issues: [{
                category: "Explanation errors",
                severity: "major",
                issue: "The explanation does not provide enough reasoning for the answer.",
                evidence: "The explanation states the answer without explaining the role of the nucleus.",
            }],
        }));
        const checked = await call("submit_checks", { code, checks });
        assert.ok(!checked.isError, checked.text);
        assert.match(checked.text, new RegExp(`Accepted ${reviewedNumbers.length} checks?`));
        for (const number of reviewedNumbers)
            checkedNumbers.add(number);
    }
    assert.equal(blindBatches, 25);
    assert.equal(checkedNumbers.size, 500);

    const report = await call("write_report", { code, folder: ctx.config.stateDir });
    assert.ok(!report.isError, report.text);
    const path = /Report written and read back: (.+\.xlsx)/.exec(report.text)?.[1];
    const sheets = await readXlsx(path);
    assert.equal(sheets.length, 1);
    assert.equal(sheets[0].rows.length, 501);
    assert.equal(db.calls.length, 0);
});

test("the course rubric client uses the read-only course rubric endpoint", async () => {
    const calls = [];
    const payload = { course_id: COURSE, exists: true, sections: {} };
    const client = new ApiClient({
        config: { apiUrl: "https://api.example.test" },
        session: { getAccessToken: async () => "test-token" },
        fetch: async (url, init) => {
            calls.push({ url, init });
            return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
        },
    });
    assert.deepEqual(await client.getCourseRubric(COURSE), payload);
    assert.equal(calls[0].url, `https://api.example.test/api/oe/courses/${COURSE}/rubric`);
    assert.equal(calls[0].init.method, "GET");
    assert.equal(calls[0].init.headers.Authorization, "Bearer test-token");
});
