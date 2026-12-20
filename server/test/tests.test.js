// Internal question-list helpers stay covered even though test-repair tools are not exposed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { dropQuestion, retarget, swapQuestion } from "../dist/qa/tests.js";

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
