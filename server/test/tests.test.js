// check_tests: a course's tests against the team's rules, repaired only with fix true. Runs offline.
// Run from the repository root: node --test server/test/
import assert from "node:assert/strict";
import { test } from "node:test";
import { dropQuestion, retarget, swapQuestion } from "../dist/qa/tests.js";
import { connect, fakeContext, fakeRigorup } from "./fake.js";

const C = "22222222-2222-4222-8222-222222222222";
const TREE = { course_id: C, course_name: "Cambridge IGCSE Physics (0625)", modules: [{ id: "m1", title: "Motion", sub_modules: [{ id: "s1", title: "Speed and Velocity", micro_modules: [] }, { id: "s2", title: "Forces", micro_modules: [] }] }] };
const mcq = (i, over = {}) => ({
    id: `p${i}`,
    course_id: C,
    question_type: "multiple_choice",
    status: "published",
    difficulty: "easy",
    module_id: "m1",
    sub_module_id: "s1",
    tags_jsonb: ["speed and velocity", "speedandvelocity"],
    content: `Question ${i}`,
    answer_options: [{ text: "a" }, { text: "b" }, { text: "c" }, { text: "d" }],
    correct_answers: [0],
    created_at: `2026-01-01T00:00:${String(i).padStart(2, "0")}Z`,
    ...over,
});
const questions = [...Array.from({ length: 12 }, (_, i) => mcq(i + 1)), mcq(13, { difficulty: "medium" }), mcq(14, { sub_module_id: "s2", tags_jsonb: ["forces"] }), mcq(15, { status: "draft" })];
const easy = {
    id: "t1",
    course_id: C,
    description: "easy - speed and velocity - sub module",
    type: "focused",
    status: "published",
    time_limit_minutes: 10,
    metadata: { description: "easy - speed and velocity - sub module" },
    test_data: { version: 2, questionOrder: ["p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8", "gone-1"], questionAssignments: { s1: ["p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8", "gone-1"] }, nodeMetadata: { s1: { marksAllocated: 9, mode: "manual", randomCount: null } }, totalMarks: 9, analytics: { questionCount: 9 } },
};
const practice = { id: "t2", course_id: C, description: "Practice Paper 1 (P2)", type: "comprehensive", status: "published", time_limit_minutes: 60, metadata: {}, test_data: { version: 2, questionOrder: ["p13", "gone-2"], questionAssignments: { s1: ["p13", "gone-2"] }, totalMarks: 2 } };

test("check_tests reports first, and with fix fills, renames and times a Focused test from the bank", async () => {
    const { api, db } = fakeRigorup({ tree: TREE, questions, tests: [easy, practice] });
    const ctx = fakeContext(api);
    const { call } = await connect(ctx);
    const report = await call("check_tests", { course: C });
    assert.ok(!report.isError, report.text);
    assert.match(report.text, /2 tests checked; 2 with problems/);
    assert.match(report.text, /1 of its questions no longer exist/);
    assert.match(report.text, /2 easy questions short of 10; 2 can be added/);
    assert.match(report.text, /should be "Easy - Speed and Velocity - Sub Module"/);
    assert.match(report.text, /its time is 10 minutes; a Easy Focused test has 5|its time is 10 minutes; an? Easy Focused test has 5/);
    assert.match(report.text, /Speed and Velocity: no Medium, Hard, Mixed Focused tests/);
    assert.match(report.text, /Nothing changed/);
    assert.equal(db.calls.length, 0);

    const fixed = await call("check_tests", { course: C, fix: true });
    assert.ok(!fixed.isError, fixed.text);
    const t1 = db.tests.get("t1");
    assert.equal(t1.description, "Easy - Speed and Velocity - Sub Module");
    assert.equal(t1.time_limit_minutes, 5);
    assert.deepEqual(t1.test_data.questionOrder, ["p1", "p2", "p3", "p4", "p5", "p6", "p7", "p8", "p9", "p10"]);
    assert.equal(t1.test_data.analytics.questionCount, 10);
    assert.deepEqual(t1.test_data.analytics.difficultyDistribution, { easy: 10, medium: 0, hard: 0 });
    assert.equal(t1.metadata.description, "Easy - Speed and Velocity - Sub Module");
    const t2 = db.tests.get("t2");
    assert.deepEqual(t2.test_data.questionOrder, ["p13", "gone-2"], "a comprehensive test is only reported");
    assert.match(fixed.text, /Nothing the plugin may change: a person decides/);
});

test("test_data helpers swap, drop and recount questions without touching other topics", () => {
    const data = { questionOrder: ["a", "b"], questionAssignments: { s1: ["a"], s2: ["b"] }, questionGroups: [{ questionIds: ["a"] }], nodeMetadata: { s1: { marksAllocated: 2 }, s2: { marksAllocated: 1 } }, totalMarks: 3, analytics: { questionCount: 2, moduleBreakdown: { s1: { questionCount: 1, totalMarks: 2 } }, difficultyDistribution: { easy: 1, medium: 1, hard: 0 } } };
    const swapped = swapQuestion(data, "a", "z");
    assert.deepEqual(swapped.questionOrder, ["z", "b"]);
    assert.deepEqual(swapped.questionAssignments.s1, ["z"]);
    assert.deepEqual(swapped.questionGroups[0].questionIds, ["z"]);
    const dropped = dropQuestion(data, "a", { points: 2, difficulty: "easy" });
    assert.deepEqual(dropped.questionOrder, ["b"]);
    assert.equal(dropped.questionAssignments.s1, undefined);
    assert.equal(dropped.questionGroups.length, 0);
    assert.equal(dropped.totalMarks, 1);
    assert.equal(dropped.nodeMetadata.s1.marksAllocated, 0);
    assert.deepEqual(dropped.analytics.difficultyDistribution, { easy: 0, medium: 1, hard: 0 });
    const rows = new Map([["a", { id: "a", difficulty: "hard", sub_module_id: "s1" }], ["c", { id: "c", difficulty: "easy", sub_module_id: "s3" }]]);
    const re = retarget(data, ["a", "c"], rows);
    assert.deepEqual(re.questionAssignments, { s1: ["a"], s3: ["c"] });
    assert.deepEqual(re.analytics.difficultyDistribution, { easy: 1, medium: 0, hard: 1 });
    assert.equal(re.totalMarks, 2);
});
