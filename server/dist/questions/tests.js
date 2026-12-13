/**
 * Tests made from saved questions, by the academic team's rules, in the shape the Teacher dashboard saves them
 * (test_papers_v2: Teacher/src/components/tests/TestEdit.tsx transformToDB and its publish save).
 * - A topic PDF: four Focused tests for each sub-module of its questions.
 * - A past paper on its own (new MCQs): one Comprehensive test "Practice Paper N (Px)".
 * - A past paper with its mark scheme (copied): one Comprehensive test "Month Year Paper N Code".
 */
/** The four Focused tests of a sub-module: question counts by difficulty and minutes. */
export const FOCUSED_TESTS = [
    { level: "Easy", easy: 10, medium: 0, hard: 0, minutes: 5 },
    { level: "Medium", easy: 0, medium: 10, hard: 0, minutes: 10 },
    { level: "Hard", easy: 0, medium: 0, hard: 10, minutes: 20 },
    { level: "Mixed", easy: 4, medium: 6, hard: 10, minutes: 35 },
];
export const COMPREHENSIVE_MINUTES = 60;
/** "Easy - Opportunity Cost - Sub Module". */
export const focusedName = (level, subModuleTitle) => `${level} - ${String(subModuleTitle).trim()} - Sub Module`;
/** "Practice Paper 3 (P2)" for Paper 2; "Practice Paper 3" when there is no paper number. */
export function practiceName(n, paperNumber) {
    const digits = /\d+/.exec(String(paperNumber ?? ""))?.[0];
    return digits ? `Practice Paper ${n} (P${digits})` : `Practice Paper ${n}`;
}
/** "May/June 2025 Paper 2 0610/22" from the paper's details [month, year, paper number, paper code]. */
export const pastPaperName = (details) => details.slice(0, 4).map((d) => String(d).trim()).join(" ");
/** One more than the highest "Practice Paper N" already in the course (any status), so numbers never repeat. */
export function nextPracticeNumber(names) {
    let highest = 0;
    for (const name of names) {
        const n = /^\s*practice paper (\d+)\b/i.exec(String(name ?? ""))?.[1];
        if (n)
            highest = Math.max(highest, Number(n));
    }
    return highest + 1;
}
/** A node's marks: a leaf's points, or an answerable parent's own points plus its parts' (backend question_import._marks). */
function nodeMarks(node) {
    const kids = Array.isArray(node.parts) ? node.parts : [];
    const own = kids.length ? node.own_points : node.points;
    return Number(own || 0) + kids.reduce((sum, k) => sum + nodeMarks(k), 0);
}
/** What a question adds to the test's total; a question without marks counts 1, as the dashboard counts it. */
export function questionMarks(tree) {
    const marks = Array.isArray(tree.parts) && tree.parts.length ? nodeMarks(tree) : Number(tree.points || 0);
    return marks > 0 ? marks : 1;
}
/** The deepest topic of a question, or of its first part that has one (backend question_import._topic_node). */
export function topicNode(tree) {
    for (const key of ["micro_module_id", "sub_module_id", "module_id"]) {
        if (typeof tree[key] === "string" && tree[key])
            return tree[key];
    }
    for (const part of Array.isArray(tree.parts) ? tree.parts : []) {
        const found = topicNode(part);
        if (found)
            return found;
    }
    return null;
}
const difficultyOf = (tree) => {
    const d = String(tree.difficulty ?? "medium").toLowerCase();
    return d === "easy" || d === "hard" ? d : "medium";
};
/** test_data version 2: the questions in the given order, assigned to their topics, with marks and counts. */
export function buildTestData(trees, courseId) {
    const questionAssignments = {};
    const nodeMetadata = {};
    const moduleBreakdown = {};
    const difficultyDistribution = { easy: 0, medium: 0, hard: 0 };
    for (const tree of trees) {
        const node = topicNode(tree);
        const marks = questionMarks(tree);
        (questionAssignments[node] ??= []).push(tree.id);
        nodeMetadata[node] ??= { marksAllocated: 0, mode: "manual", randomCount: null };
        nodeMetadata[node].marksAllocated += marks;
        moduleBreakdown[node] ??= { questionCount: 0, totalMarks: 0 };
        moduleBreakdown[node].questionCount += 1;
        moduleBreakdown[node].totalMarks += marks;
        difficultyDistribution[difficultyOf(tree)] += 1;
    }
    const totalMarks = Object.values(nodeMetadata).reduce((sum, m) => sum + m.marksAllocated, 0);
    return {
        version: 2,
        courseId,
        questionAssignments,
        questionOrder: trees.map((t) => t.id),
        questionGroups: [],
        nodeMetadata,
        totalMarks,
        analytics: { questionCount: trees.length, moduleBreakdown, difficultyDistribution },
    };
}
/** courses.course_structure as the flat node list the dashboard snapshots (backend question_import.course_nodes). */
export function courseNodes(structure) {
    if (!structure || typeof structure !== "object")
        return [];
    if (Array.isArray(structure.nodes))
        return structure.nodes;
    const nodes = [];
    (structure.modules ?? []).forEach((m, mi) => {
        nodes.push({ id: m.id, type: "module", parentId: null, title: m.title, orderIndex: mi });
        (m.sub_modules ?? []).forEach((s, si) => {
            nodes.push({ id: s.id, type: "sub_module", parentId: m.id, title: s.title, orderIndex: si });
            (s.micro_modules ?? []).forEach((t, ti) => {
                nodes.push({ id: t.id, type: "micro_module", parentId: s.id, title: t.title, orderIndex: ti });
            });
        });
    });
    return nodes;
}
/** The test_papers_v2 row, saved as a draft first, with the fields the dashboard writes. */
export function testRow({ course, courseId, name, type, minutes, testData, profile, now }) {
    return {
        course_id: courseId,
        description: name,
        type,
        mode: "normal",
        status: "draft",
        subject: course.subject ?? null,
        marking_schema: course.marking_schema ?? "mastery",
        marking_schema_id: course.marking_schema_id ?? null,
        organization_id: profile.organizationId ?? null,
        created_by: profile.userId,
        time_limit_minutes: minutes,
        test_data: testData,
        test_structure_snapshot: { version: 2, snapshotAt: now, nodes: courseNodes(course.course_structure) },
        metadata: {
            description: name,
            duration_minutes: minutes,
            totalMarks: testData.totalMarks,
            total_marks: testData.totalMarks,
            questionCount: testData.questionOrder.length,
            difficultyDistribution: testData.analytics.difficultyDistribution,
            creation_pending: false,
        },
    };
}
/**
 * Whether the picker's questions are exactly what a focused test needs: the counts by difficulty and all from the
 * sub-module. Returns null when they are, or why not.
 */
export function pickProblem(spec, picked, subModuleId) {
    const want = { easy: spec.easy, medium: spec.medium, hard: spec.hard };
    for (const level of ["easy", "medium", "hard"]) {
        const shortfall = (picked.warnings ?? []).find((w) => String(w?.difficulty ?? "").toLowerCase() === level);
        if (want[level] > 0 && shortfall && Number(shortfall.available) < want[level])
            return `it needs ${want[level]} ${level} questions; the sub-module has ${shortfall.available}`;
    }
    const questions = picked.questions ?? [];
    const stray = questions.filter((q) => q.sub_module_id !== subModuleId);
    if (stray.length)
        return `the picker chose ${stray.length} question${stray.length === 1 ? "" : "s"} not in this sub-module`;
    const got = { easy: 0, medium: 0, hard: 0 };
    for (const q of questions)
        got[String(q.difficulty ?? "").toLowerCase()] = (got[String(q.difficulty ?? "").toLowerCase()] ?? 0) + 1;
    for (const level of ["easy", "medium", "hard"]) {
        if (got[level] !== want[level])
            return `it needs ${want[level]} ${level} questions; the picker found ${got[level]}`;
    }
    return null;
}
