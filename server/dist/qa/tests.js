import { FOCUSED_TESTS, focusedName, topicNode } from "../questions/tests.js";
/**
 * The tests side of the QA: a test lists its questions by id inside test_data (test_papers_v2, by UUID, not a
 * foreign key), so a deleted question leaves a hole. These helpers swap a replacement into a test, and check a
 * course's tests against the academic team's rules (four Focused tests per sub-module, 10/10/10/20 questions,
 * named "<Difficulty> - <Sub-module> - Sub Module").
 */
export const FOCUSED_NAME = /^\s*(easy|medium|hard|mixed)\s*-\s*(.+?)\s*-\s*sub[\s-]*module\s*$/i;
const LEVELS = new Map(FOCUSED_TESTS.map((t) => [t.level.toLowerCase(), t]));
export const orderOf = (test) => (Array.isArray(test?.test_data?.questionOrder) ? test.test_data.questionOrder.map(String) : []);
/** test_data with every occurrence of one question id replaced by another (order, topic lists and groups alike). */
export function swapQuestion(testData, fromId, toId) {
    const walk = (value) => {
        if (value === fromId)
            return toId;
        if (Array.isArray(value))
            return value.map(walk);
        if (value && typeof value === "object")
            return Object.fromEntries(Object.entries(value).map(([k, v]) => [k === fromId ? toId : k, walk(v)]));
        return value;
    };
    return walk(testData);
}
const marksOf = (row) => {
    const points = Number(row?.points ?? 0);
    return points > 0 ? points : 1;
};
const difficultyOf = (row) => {
    const d = String(row?.difficulty ?? "medium").toLowerCase();
    return d === "easy" || d === "hard" ? d : "medium";
};
/**
 * test_data without one question: it is taken out of the order, its topic list and any group, and its marks, count
 * and difficulty are taken off the totals. Nothing else changes, so a past paper's own marks stay as they were.
 */
export function dropQuestion(testData, id, row) {
    const data = JSON.parse(JSON.stringify(testData ?? {}));
    let node = null;
    for (const [key, ids] of Object.entries(data.questionAssignments ?? {}))
        if (Array.isArray(ids) && ids.map(String).includes(id))
            node = key;
    const strip = (value) => {
        if (Array.isArray(value))
            return value.filter((v) => v !== id).map(strip);
        if (value && typeof value === "object")
            return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, strip(v)]));
        return value;
    };
    const cleaned = strip(data);
    for (const [key, ids] of Object.entries(cleaned.questionAssignments ?? {}))
        if (Array.isArray(ids) && !ids.length)
            delete cleaned.questionAssignments[key];
    if (Array.isArray(cleaned.questionGroups))
        cleaned.questionGroups = cleaned.questionGroups.filter((g) => !(g && typeof g === "object" && Array.isArray(g.questionIds) && !g.questionIds.length));
    const marks = marksOf(row);
    const minus = (v, by) => Math.max(0, Number(v ?? 0) - by);
    if (node && cleaned.nodeMetadata?.[node])
        cleaned.nodeMetadata[node].marksAllocated = minus(cleaned.nodeMetadata[node].marksAllocated, marks);
    if (typeof cleaned.totalMarks === "number")
        cleaned.totalMarks = minus(cleaned.totalMarks, marks);
    if (cleaned.analytics) {
        cleaned.analytics.questionCount = Array.isArray(cleaned.questionOrder) ? cleaned.questionOrder.length : minus(cleaned.analytics.questionCount, 1);
        const b = node ? cleaned.analytics.moduleBreakdown?.[node] : null;
        if (b) {
            b.questionCount = minus(b.questionCount, 1);
            b.totalMarks = minus(b.totalMarks, marks);
        }
        const d = cleaned.analytics.difficultyDistribution;
        if (d && typeof d === "object")
            d[difficultyOf(row)] = minus(d[difficultyOf(row)], 1);
    }
    return cleaned;
}
/**
 * test_data for a new list of questions: each kept question stays under the topic it was listed under, an added one
 * goes under its own deepest topic; marks, counts and the difficulty mix are worked out again from the rows.
 */
export function retarget(testData, newOrder, rowsById) {
    const data = JSON.parse(JSON.stringify(testData ?? {}));
    const wasUnder = new Map();
    for (const [node, ids] of Object.entries(data.questionAssignments ?? {}))
        for (const id of Array.isArray(ids) ? ids : [])
            wasUnder.set(String(id), node);
    const assignments = {};
    const breakdown = {};
    const distribution = { easy: 0, medium: 0, hard: 0 };
    const marksByNode = {};
    for (const id of newOrder) {
        const row = rowsById.get(id);
        const node = wasUnder.get(id) ?? topicNode(row ?? {}) ?? "unassigned";
        (assignments[node] ??= []).push(id);
        const marks = marksOf(row);
        marksByNode[node] = (marksByNode[node] ?? 0) + marks;
        breakdown[node] ??= { questionCount: 0, totalMarks: 0 };
        breakdown[node].questionCount += 1;
        breakdown[node].totalMarks += marks;
        distribution[difficultyOf(row)] += 1;
    }
    const metadata = {};
    for (const [node, marks] of Object.entries(marksByNode))
        metadata[node] = { ...(data.nodeMetadata?.[node] ?? { mode: "manual", randomCount: null }), marksAllocated: marks };
    const keep = new Set(newOrder);
    data.questionOrder = [...newOrder];
    data.questionAssignments = assignments;
    data.nodeMetadata = metadata;
    if (Array.isArray(data.questionGroups))
        data.questionGroups = data.questionGroups
            .map((g) => (g && typeof g === "object" && Array.isArray(g.questionIds) ? { ...g, questionIds: g.questionIds.filter((id) => keep.has(String(id))) } : g))
            .filter((g) => !(g && typeof g === "object" && Array.isArray(g.questionIds) && !g.questionIds.length));
    data.totalMarks = Object.values(marksByNode).reduce((a, b) => a + b, 0);
    data.analytics = { ...(data.analytics ?? {}), questionCount: newOrder.length, moduleBreakdown: breakdown, difficultyDistribution: distribution };
    return data;
}
/** The test's metadata with its counts brought in line with new test_data (and its name, when renamed). */
export function retargetMetadata(metadata, testData, name) {
    const out = { ...(metadata && typeof metadata === "object" ? metadata : {}) };
    out.questionCount = Array.isArray(testData.questionOrder) ? testData.questionOrder.length : out.questionCount;
    if (typeof testData.totalMarks === "number") {
        out.totalMarks = testData.totalMarks;
        out.total_marks = testData.totalMarks;
    }
    if (testData.analytics?.difficultyDistribution)
        out.difficultyDistribution = testData.analytics.difficultyDistribution;
    if (name && typeof out.description === "string")
        out.description = name;
    return out;
}
/**
 * What a Focused test should be: its level and sub-module, from its name when the name follows the format, else from
 * its questions (all from one sub-module, with the counts of one level). Null when it is not a Focused test.
 */
export function focusedShape(test, rowsById, index) {
    const name = String(test.description ?? "");
    const match = FOCUSED_NAME.exec(name);
    const present = orderOf(test).map((id) => rowsById.get(id)).filter(Boolean);
    const subCounts = new Map();
    for (const row of present)
        subCounts.set(row.sub_module_id, (subCounts.get(row.sub_module_id) ?? 0) + 1);
    const majority = [...subCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    let sub = null;
    if (match) {
        const wanted = match[2].trim().toLowerCase();
        const named = [...index.subs.values()].filter((s) => s.title.toLowerCase() === wanted);
        sub = named.find((s) => s.id === majority) ?? named[0] ?? null;
    }
    if (!sub && majority && (test.type === "focused" || match))
        sub = index.subs.get(majority) ?? null;
    if (!sub)
        return null;
    let level = match ? LEVELS.get(match[1].toLowerCase()) : null;
    if (!level) {
        if (test.type !== "focused")
            return null;
        const d = { easy: 0, medium: 0, hard: 0 };
        for (const row of present)
            d[difficultyOf(row)] += 1;
        level = present.length >= 15 && d.hard > 0 && (d.easy > 0 || d.medium > 0) ? LEVELS.get("mixed") : d.easy >= d.medium && d.easy >= d.hard ? LEVELS.get("easy") : d.medium >= d.hard ? LEVELS.get("medium") : LEVELS.get("hard");
    }
    return { sub, level, expectedName: focusedName(level.level, sub.title) };
}
/**
 * One test against the rules. rows: the course's questions by id. Returns the problems, and (when fixing) the new
 * test_data, metadata and name. A Focused test short of questions is filled from published single-answer MCQs of its
 * sub-module at the missing difficulty, oldest first, never one it already has; a question from another sub-module or
 * at the wrong difficulty is reported, not removed.
 */
export function checkTest(test, rowsById, index, bank) {
    const problems = [];
    const order = orderOf(test);
    const gone = order.filter((id) => !rowsById.has(id));
    const present = order.filter((id) => rowsById.has(id));
    const shape = focusedShape(test, rowsById, index);
    const name = String(test.description ?? "").trim();
    let rename = null;
    const added = [];
    if (gone.length)
        problems.push(`${gone.length} of its questions no longer exist (deleted or archived)`);
    if (shape) {
        const want = { easy: shape.level.easy, medium: shape.level.medium, hard: shape.level.hard };
        const have = { easy: 0, medium: 0, hard: 0 };
        const stray = [];
        for (const id of present) {
            const row = rowsById.get(id);
            have[difficultyOf(row)] += 1;
            if (row.sub_module_id !== shape.sub.id)
                stray.push(id);
        }
        if (stray.length)
            problems.push(`${stray.length} question${stray.length === 1 ? " is" : "s are"} not from its sub-module "${shape.sub.title}" (a person decides: ${stray.slice(0, 5).join(", ")}${stray.length > 5 ? ", …" : ""})`);
        for (const level of ["easy", "medium", "hard"]) {
            if (have[level] > want[level])
                problems.push(`it has ${have[level]} ${level} questions; a ${shape.level.level} Focused test has ${want[level]} (a person removes the extra)`);
            const short = want[level] - have[level];
            if (short <= 0)
                continue;
            const taken = new Set([...order, ...added]);
            const pool = (bank.get(`${shape.sub.id}|${level}`) ?? []).filter((r) => !taken.has(r.id));
            const picks = pool.slice(0, short);
            added.push(...picks.map((r) => r.id));
            problems.push(`it is ${short} ${level} question${short === 1 ? "" : "s"} short of ${want[level]}${picks.length ? `; ${picks.length} can be added from the bank` : ""}${picks.length < short ? `; the bank has ${picks.length ? "only these" : "no more"} published ${level} MCQs in "${shape.sub.title}" to add` : ""}`);
        }
        if (name !== shape.expectedName) {
            rename = shape.expectedName;
            problems.push(`its name "${name}" should be "${shape.expectedName}"`);
        }
    }
    const changed = gone.length > 0 && shape ? true : added.length > 0 || rename !== null;
    if (!changed)
        return { problems, shape, fix: null };
    // Holes are closed only in a Focused test, whose rules say what fills them; other tests are reported.
    const newOrder = shape ? [...present, ...added] : order;
    const testData = shape ? retarget(test.test_data, newOrder, rowsById) : test.test_data;
    return {
        problems,
        shape,
        fix: {
            description: rename ?? name,
            test_data: testData,
            metadata: shape ? retargetMetadata(test.metadata, testData, rename) : test.metadata,
            added,
            removed: shape ? gone : [],
        },
    };
}
/** The bank a Focused test is filled from: published single-answer MCQs, by "<sub-module id>|<difficulty>", oldest first. */
export function fillBank(rows, exclude = new Set()) {
    const bank = new Map();
    for (const row of rows) {
        if (row.status !== "published" || row.question_type !== "multiple_choice" || exclude.has(row.id) || !row.sub_module_id)
            continue;
        const key = `${row.sub_module_id}|${difficultyOf(row)}`;
        (bank.get(key) ?? bank.set(key, []).get(key)).push(row);
    }
    for (const list of bank.values())
        list.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || a.id.localeCompare(b.id));
    return bank;
}
