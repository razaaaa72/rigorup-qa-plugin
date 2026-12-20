// A fake Rigorup for the offline tests: questions, parts and tests kept in memory, with the same guards as the
// real one (a change or delete only matches the row's updated_at; an import gives new ids). Nothing here goes online.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCanvas } from "@napi-rs/canvas";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "../dist/server.js";

export const STORAGE = "https://sb.example.test/storage/v1/object";
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

export function fakeRigorup({ tree, questions = [], tests = [], passages = {}, courseRubric = null }) {
    let clock = 0;
    let ids = 0;
    const stamp = () => {
        clock += 1;
        return `2026-12-14T10:${String(Math.floor(clock / 60)).padStart(2, "0")}:${String(clock % 60).padStart(2, "0")}.000000+00:00`;
    };
    const db = {
        questions: new Map(questions.map((q) => [q.id, { parent_id: null, root_id: null, updated_at: stamp(), points: 1, ...clone(q) }])),
        tests: new Map(tests.map((t) => [t.id, { updated_at: stamp(), ...clone(t) }])),
        calls: [],
        imports: [],
    };
    const png = createCanvas(40, 30).encode("png");
    const top = (r) => !r.parent_id;
    const api = {
        findCourses: async (_org, name) => (tree.course_name.toLowerCase().includes(name.toLowerCase()) ? [{ id: tree.course_id, title: tree.course_name }] : []),
        getCourseTree: async (id) => {
            if (id !== tree.course_id)
                throw new Error(`no course ${id}`);
            return clone(tree);
        },
        getCourseRubric: async (id) => {
            if (id !== tree.course_id)
                throw new Error(`no course rubric ${id}`);
            return clone(courseRubric ?? { course_id: id, exists: false, sections: {} });
        },
        listCourseQuestions: async (courseId, sub = null) => [...db.questions.values()].filter((r) => r.course_id === courseId && top(r) && r.status !== "archived" && (!sub || r.sub_module_id === sub)).map(clone),
        listPartRoots: async (courseId) => new Set([...db.questions.values()].filter((r) => r.course_id === courseId && r.parent_id).map((r) => r.root_id)),
        getTrees: async (list) => list.map((id) => {
            const root = db.questions.get(id);
            const parts = [...db.questions.values()].filter((r) => r.parent_id === id).map((p) => ({ id: p.id, label: p.label, type: p.question_type, content: p.content, points: p.points, image_url: p.image_url ?? null, rubric: clone(p.rubric ?? {}) }));
            return { id, type: root.question_type, title: root.title, content: root.content, status: root.status, updated_at: root.updated_at, parts };
        }),
        getPassages: async (list) => new Map(list.filter((id) => passages[id]).map((id) => [id, passages[id]])),
        getQuestionRow: async (id) => clone(db.questions.get(id)) ?? null,
        getQuestionRowsById: async (list) => new Map(list.filter((id) => db.questions.has(id)).map((id) => [id, clone(db.questions.get(id))])),
        updateQuestionRow: async (id, updatedAt, patch) => {
            db.calls.push(["update", id, clone(patch)]);
            const row = db.questions.get(id);
            if (!row || row.updated_at !== updatedAt)
                return null;
            Object.assign(row, clone(patch), { updated_at: stamp() });
            return clone(row);
        },
        deleteQuestionRow: async (id) => {
            db.calls.push(["delete", id]);
            return db.questions.delete(id) ? 1 : 0;
        },
        deleteQuestionTree: async (id) => {
            db.calls.push(["delete_tree", id]);
            for (const [k, r] of db.questions)
                if (r.root_id === id)
                    db.questions.delete(k);
            return db.questions.delete(id) ? { ok: true } : { ok: false, reason: "question_not_found", message: "not found" };
        },
        importQuestions: async (request) => {
            db.imports.push(clone(request));
            const saved = request.questions.map((q, index) => {
                ids += 1;
                const id = `new-${ids}`;
                db.questions.set(id, { id, course_id: request.course_id, status: request.status, created_at: `2026-12-14T11:00:${String(ids).padStart(2, "0")}Z`, updated_at: stamp(), parent_id: null, root_id: null, points: 1, paragraph_id: null, image_url: null, micro_module_id: null, ...clone(q), key: undefined });
                return { index, id, created: true };
            });
            return { ok: true, saved, warnings: [] };
        },
        listCourseTests: async (courseId) => [...db.tests.values()].filter((t) => t.course_id === courseId).map(clone),
        updateTest: async (id, courseId, updatedAt, patch) => {
            db.calls.push(["update_test", id, clone(patch)]);
            const t = db.tests.get(id);
            if (!t || t.course_id !== courseId || (updatedAt && t.updated_at !== updatedAt))
                return null;
            Object.assign(t, clone(patch), { updated_at: stamp() });
            return { id, updated_at: t.updated_at };
        },
        downloadPicture: async () => png,
        uploadPicture: async () => `${STORAGE}/public/question-images/u1/drawn-1.png`,
        getQuestion: async (id) => clone(db.questions.get(id)) ?? null,
        editParts: async () => ({ ok: true, warnings: [] }),
    };
    return { api, db, stamp };
}

export function fakeContext(api) {
    const stateDir = mkdtempSync(join(tmpdir(), "rigorup-qa-test-"));
    return {
        config: { env: "test", apiHost: "api.example.test", apiUrl: "https://api.example.test", supabaseUrl: "https://sb.example.test", supabaseAnonKey: "anon", stateDir },
        session: { status: async () => ({ signedIn: true, profile: { userId: "u1", email: "reviewer@example.test", phone: null, role: "teacher", organizationId: "org1" } }) },
        api,
    };
}

export async function connect(ctx) {
    const server = createServer(() => ctx, null);
    const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: "qa-test", version: "1.0.0" });
    await client.connect(clientSide);
    const call = async (name, args = {}) => {
        const result = await client.callTool({ name, arguments: args });
        const text = result.content.filter((c) => c.type === "text").map((c) => c.text).join("\n");
        return { result, text, isError: Boolean(result.isError), images: result.content.filter((c) => c.type === "image") };
    };
    return { client, call };
}

/** The letter a blind sheet shows for an option's text, for question number n. */
export function letterFor(sheet, n, optionText) {
    const start = sheet.indexOf(`Q${n}. `);
    if (start < 0)
        throw new Error(`Q${n} is not on the page`);
    const rest = sheet.slice(start + 3);
    const next = rest.search(/\nQ\d+\. /);
    const block = next < 0 ? sheet.slice(start) : sheet.slice(start, start + 3 + next);
    const line = block.split("\n").find((l) => l.endsWith(`) ${optionText}`));
    if (!line)
        throw new Error(`option "${optionText}" is not shown for Q${n}`);
    return line[0];
}
