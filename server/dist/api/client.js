import { randomBytes } from "node:crypto";
import { z } from "zod";
import { backendDetail, readJson, SignedOutError, UserFacingError } from "../errors.js";
const named = z.object({ id: z.string(), title: z.string().nullish() });
/** GET /api/mapping/course-tree/{course_id} (backend/app/routers/mapping.py). */
export const courseTreeSchema = z.object({
    course_id: z.string(),
    course_name: z.string().nullish(),
    total_nodes: z.number().optional(),
    modules: z.array(named.extend({
        sub_modules: z.array(named.extend({ micro_modules: z.array(named).default([]) })).default([]),
    })),
});
/** One problem the backend found, as save_question_trees and the importer report it. */
const problemErrorSchema = z.object({
    path: z.string().nullish(),
    code: z.string().nullish(),
    error: z.string().catch("(no message)"),
});
const problemSchema = z.object({
    index: z.number().nullish(),
    label: z.string().nullish(),
    errors: z.array(problemErrorSchema).default([]),
});
const importOkSchema = z.object({
    ok: z.literal(true),
    questions: z.array(z.object({ index: z.number().nullish(), id: z.string(), label: z.string().nullish(), created: z.boolean().nullish() })).default([]),
    warnings: z.array(z.unknown()).nullish(),
});
const treeOkSchema = z.object({
    ok: z.literal(true),
    created: z.boolean().nullish(),
    tree: z.object({ id: z.string() }).loose().nullish(),
    warnings: z.array(z.unknown()).nullish(),
});
/** The question picker's answer (backend models/test_creation.py GenerateGenericResponse). */
const pickedSchema = z.object({
    total_selected: z.number(),
    questions: z.array(z.object({
        id: z.string(),
        difficulty: z.string().nullish(),
        sub_module_id: z.string().nullish(),
        module_id: z.string().nullish(),
        micro_module_id: z.string().nullish(),
    }).loose()),
    warnings: z.array(z.object({ difficulty: z.string(), requested: z.number(), available: z.number(), shortfall: z.number() }).loose()).nullish(),
    compensations: z.array(z.unknown()).nullish(),
}).loose();
/** A course row the reviewer can see (Supabase `courses`, under the same row rules as the Teacher dashboard). */
const courseRowSchema = z.object({
    id: z.string(),
    title: z.string().nullish(),
    board: z.string().nullish(),
    subject: z.string().nullish(),
    qualification: z.string().nullish(),
    tier: z.string().nullish(),
    status: z.string().nullish(),
});
/** A top-level question row the reviewer can see. */
const questionRowSchema = z.object({
    id: z.string(),
    title: z.string().nullish(),
    status: z.string().nullish(),
    question_type: z.string().nullish(),
    course_id: z.string().nullish(),
    created_at: z.string().nullish(),
});
/** GET /api/questions/{id}/tree: the question with its parts, plus whether it can still change. */
const loadedTreeSchema = z
    .object({
    id: z.string(),
    updated_at: z.string(),
    status: z.string().nullish(),
    course_id: z.string().nullish(),
    title: z.string().nullish(),
    in_use: z.boolean().default(false),
    locked: z.boolean().default(false),
})
    .loose();
/** Words for a PostgREST ilike filter: letters and digits only, so no filter syntax can get through. */
export function searchWords(text) {
    return [...new Set(text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 0))].slice(0, 6);
}
/** Turns a backend warning (a string or an object) into one readable line. */
export function warningText(w) {
    if (typeof w === "string")
        return w;
    if (w && typeof w === "object") {
        const o = w;
        const text = o.warning ?? o.message ?? o.error ?? o.code;
        const where = o.label ?? o.path;
        if (typeof text === "string")
            return typeof where === "string" ? `${where}: ${text}` : text;
    }
    return JSON.stringify(w).slice(0, 300);
}
/** FastAPI sends a refusal as `detail`; the question functions put their own `{ok:false, ...}` object there. */
function detailObject(body) {
    const detail = body && typeof body === "object" ? body.detail : undefined;
    return detail && typeof detail === "object" && !Array.isArray(detail) ? detail : null;
}
const REASONS = {
    invalid: "The backend refused it as invalid.",
    not_owner: "This account may not change that question.",
    question_not_found: "That question was not found.",
    stale: "Someone changed the question at the same time.",
    question_in_use: "The question is in use.",
    question_in_live_assignment: "The question is on a live assignment.",
};
/** Calls existing Rigorup endpoints and storage with the reviewer's own token. Nothing else. */
export class ApiClient {
    deps;
    fetch;
    constructor(deps) {
        this.deps = deps;
        this.fetch = deps.fetch ?? fetch;
    }
    async getCourseTree(courseId) {
        const res = await this.call(`${this.deps.config.apiUrl}/api/mapping/course-tree/${courseId}`, () => ({ method: "GET" }), 30_000);
        const body = await readJson(res);
        if (!res.ok)
            throw new UserFacingError(backendDetail(body, `Rigorup returned an error (${res.status}).`));
        const parsed = courseTreeSchema.safeParse(body);
        if (!parsed.success)
            throw new UserFacingError("Rigorup sent an unexpected course tree. Try again.");
        return parsed.data;
    }
    /** GET /api/oe/courses/{course_id}/rubric: the course's read-only marking reference. */
    async getCourseRubric(courseId) {
        const res = await this.call(`${this.deps.config.apiUrl}/api/oe/courses/${encodeURIComponent(courseId)}/rubric`, () => ({ method: "GET" }), 30_000);
        const body = await readJson(res);
        if (!res.ok)
            throw new UserFacingError(backendDetail(body, `Rigorup could not read the course marking rubric (${res.status}).`));
        const parsed = z.object({ course_id: z.string(), exists: z.boolean(), sections: z.record(z.string(), z.unknown()) }).safeParse(body);
        if (!parsed.success)
            throw new UserFacingError("Rigorup sent an unexpected course marking rubric. Try again.");
        return parsed.data;
    }
    /** Saves a question bank's rows as drafts, all or nothing. A 422 comes back as problems, not as an error. */
    async importQuestions(request) {
        const res = await this.call(`${this.deps.config.apiUrl}/api/questions/import`, () => jsonInit(request), 120_000);
        const body = await readJson(res);
        if (res.ok) {
            const parsed = importOkSchema.safeParse(body);
            if (!parsed.success)
                throw new UserFacingError("Rigorup saved the questions but sent an unexpected answer. Check the question database before saving again.");
            return {
                ok: true,
                saved: parsed.data.questions.map((q) => ({ index: q.index ?? null, id: q.id, created: q.created !== false })),
                warnings: (parsed.data.warnings ?? []).map(warningText),
            };
        }
        if (res.status === 422) {
            const detail = detailObject(body);
            const problems = z.array(problemSchema).safeParse(detail?.questions);
            if (problems.success && problems.data.length)
                return { ok: false, problems: problems.data, message: "Nothing in this group was saved." };
            return { ok: false, problems: [], message: backendDetail(body, "Rigorup could not read these questions.") };
        }
        throw new UserFacingError(backendDetail(body, `Rigorup returned an error (${res.status}).`));
    }
    /** Saves one question with its parts. A refusal (422/403/404/409) comes back as problems, not as an error. */
    async saveTree(request) {
        const res = await this.call(`${this.deps.config.apiUrl}/api/questions/tree`, () => jsonInit(request), 60_000);
        return treeOutcome(res);
    }
    /** Replaces a question that exists, in place: the tree keeps its own id and its parts' ids. */
    async updateTree(request) {
        const res = await this.call(`${this.deps.config.apiUrl}/api/questions/tree`, () => jsonInit(request), 60_000);
        return treeOutcome(res);
    }
    /** Changes text, marks and marking of some nodes of one question, all or nothing. */
    async editParts(questionId, request) {
        const res = await this.call(`${this.deps.config.apiUrl}/api/questions/${encodeURIComponent(questionId)}/parts`, () => ({ ...jsonInit(request), method: "PATCH" }), 60_000);
        return treeOutcome(res);
    }
    /** One question with all its parts, or null when it doesn't exist or this account can't see it. */
    async getQuestion(questionId) {
        const res = await this.call(`${this.deps.config.apiUrl}/api/questions/${encodeURIComponent(questionId)}/tree`, () => ({ method: "GET" }), 30_000);
        const body = await readJson(res);
        if (res.status === 404 || res.status === 422)
            return null;
        if (!res.ok)
            throw new UserFacingError(backendDetail(body, `Rigorup returned an error (${res.status}).`));
        const parsed = loadedTreeSchema.safeParse(body);
        if (!parsed.success)
            throw new UserFacingError("Rigorup sent an unexpected question. Try again.");
        return parsed.data;
    }
    /** Courses of the reviewer's school whose title has every word, read as the Teacher dashboard reads them. */
    async findCourses(organizationId, name) {
        const params = new URLSearchParams({
            select: "id,title,board,subject,qualification,tier,status",
            organization_id: `eq.${organizationId}`,
            order: "title.asc",
            limit: "20",
        });
        titleFilter(params, name);
        return this.rest("courses", params, z.array(courseRowSchema));
    }
    /** Top-level questions of the reviewer's school whose title has every word, newest first. */
    async findQuestions(organizationId, title, courseId) {
        const params = new URLSearchParams({
            select: "id,title,status,question_type,course_id,created_at",
            organization_id: `eq.${organizationId}`,
            parent_id: "is.null",
            order: "created_at.desc",
            limit: "20",
        });
        if (courseId)
            params.set("course_id", `eq.${courseId}`);
        titleFilter(params, title);
        return this.rest("questions", params, z.array(questionRowSchema));
    }
    /** A read through Supabase REST under the reviewer's own row rules (RLS), like the Teacher dashboard. */
    async rest(table, params, schema) {
        const res = await this.call(`${this.deps.config.supabaseUrl}/rest/v1/${table}?${params.toString()}`, () => ({ method: "GET" }), 30_000, "rest");
        const body = await readJson(res);
        if (!res.ok)
            throw new UserFacingError(`Rigorup could not search ${table} (error ${res.status}).`);
        const parsed = schema.safeParse(body);
        if (!parsed.success)
            throw new UserFacingError(`Rigorup sent unexpected ${table}. Try again.`);
        return parsed.data;
    }
    /**
     * Uploads a PNG to the question-images bucket under the reviewer's own folder, as the Teacher
     * dashboard does (Teacher/src/lib/uploads/paperPicture.ts), and returns its public link.
     */
    async uploadPicture(png) {
        const status = await this.deps.session.status();
        if (!status.signedIn)
            throw new SignedOutError("Not signed in to Rigorup. Run sign_in first.");
        const path = `${status.profile.userId}/${Date.now()}-mcp-${randomBytes(4).toString("hex")}.png`;
        const base = `${this.deps.config.supabaseUrl}/storage/v1/object`;
        const res = await this.call(`${base}/question-images/${path}`, () => ({ method: "POST", body: new Uint8Array(png), headers: { "Content-Type": "image/png", "x-upsert": "false", "Cache-Control": "3600" } }), 60_000, "storage");
        if (!res.ok) {
            const body = await readJson(res);
            const raw = body && typeof body === "object" ? body.message : undefined;
            const message = typeof raw === "string" ? raw : `error ${res.status}`;
            throw new UserFacingError(`Rigorup storage refused the picture: ${message.slice(0, 300)}`);
        }
        return `${base}/public/question-images/${path}`;
    }
    /**
     * POST /api/v1/test-creation/generate/generic (backend/app/routers/test_creation_generate.py): the question
     * picker the dashboard's Create New Test uses. It picks at random from the course's bank, drafts included.
     */
    async pickQuestions(body) {
        const res = await this.call(`${this.deps.config.apiUrl}/api/v1/test-creation/generate/generic`, () => jsonInit(body), 60_000);
        const data = await readJson(res);
        if (!res.ok)
            throw new UserFacingError(backendDetail(data, `Rigorup could not pick questions (error ${res.status}).`));
        const parsed = pickedSchema.safeParse(data);
        if (!parsed.success)
            throw new UserFacingError("Rigorup's question picker sent an unexpected answer. Try again.");
        return parsed.data;
    }
    /** GET /api/questions/trees: whole questions with their parts, 100 per call, in the order Rigorup sends them. */
    async getTrees(ids) {
        const out = [];
        for (let i = 0; i < ids.length; i += 100) {
            const batch = ids.slice(i, i + 100);
            const res = await this.call(`${this.deps.config.apiUrl}/api/questions/trees?ids=${encodeURIComponent(batch.join(","))}`, () => ({ method: "GET" }), 60_000);
            const data = await readJson(res);
            if (!res.ok)
                throw new UserFacingError(backendDetail(data, `Rigorup could not load the questions (error ${res.status}).`));
            const parsed = z.array(z.object({ id: z.string() }).loose()).safeParse(data);
            if (!parsed.success)
                throw new UserFacingError("Rigorup sent unexpected questions. Try again.");
            out.push(...parsed.data);
        }
        return out;
    }
    /** Each question's course and reading passage, which the trees leave out (as the dashboard reads them). */
    async getQuestionRows(ids) {
        const out = [];
        for (let i = 0; i < ids.length; i += 100) {
            const params = new URLSearchParams({ select: "id,course_id,paragraph_id", id: `in.(${ids.slice(i, i + 100).join(",")})` });
            out.push(...await this.rest("questions", params, z.array(z.object({ id: z.string(), course_id: z.string().nullish(), paragraph_id: z.string().nullish() }))));
        }
        return out;
    }
    /** The course fields a test copies: its subject, marking schema and structure. */
    async getCourseForTests(courseId) {
        const params = new URLSearchParams({ select: "id,subject,marking_schema,marking_schema_id,course_structure", id: `eq.${courseId}`, limit: "1" });
        const rows = await this.rest("courses", params, z.array(z.object({
            id: z.string(),
            subject: z.string().nullish(),
            marking_schema: z.string().nullish(),
            marking_schema_id: z.string().nullish(),
            course_structure: z.unknown(),
        })));
        if (!rows.length)
            throw new UserFacingError("That course was not found, or this account cannot see it.");
        return rows[0];
    }
    /** The course's tests (any status), to find a name already used and the next Practice Paper number. */
    async listTests(courseId) {
        const params = new URLSearchParams({ select: "id,description,status", course_id: `eq.${courseId}`, limit: "5000" });
        return this.rest("test_papers_v2", params, z.array(z.object({ id: z.string(), description: z.string().nullish(), status: z.string().nullish() })));
    }
    /** Saves a new test row as the dashboard does (Supabase test_papers_v2, under the reviewer's own row rules). */
    async insertTest(row) {
        const rows = await this.restWrite("POST", "test_papers_v2", null, row);
        const id = rows[0]?.id;
        if (typeof id !== "string")
            throw new UserFacingError("Rigorup did not say which test it saved. Check the course's Tests tab before trying again.");
        return { id };
    }
    /** Publishes a saved test as the dashboard's Publish button does: one row must change. */
    async publishTest(id, courseId) {
        const params = new URLSearchParams({ id: `eq.${id}`, course_id: `eq.${courseId}` });
        const rows = await this.restWrite("PATCH", "test_papers_v2", params, { status: "published", updated_at: new Date().toISOString() });
        if (rows.length !== 1)
            throw new UserFacingError("The test was saved as a draft but could not be published: Rigorup changed no row. Publish it on the Teacher dashboard.");
    }
    /** A write through Supabase REST under the reviewer's own row rules; returns the rows written. */
    async restWrite(method, table, params, body, what = "save the test") {
        const query = params ? `?${params.toString()}` : "";
        const res = await this.call(`${this.deps.config.supabaseUrl}/rest/v1/${table}${query}`, () => ({ method, ...(body === undefined ? {} : { body: JSON.stringify(body) }), headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), Prefer: "return=representation" } }), 30_000, "rest");
        const data = await readJson(res);
        if (!res.ok) {
            const live = liveLock(data);
            if (live)
                throw new UserFacingError(`It is on a test that is live as an assignment${live}, so it cannot change until that closes.`);
            const raw = data && typeof data === "object" ? data.message : undefined;
            const message = typeof raw === "string" ? raw : `error ${res.status}`;
            throw new UserFacingError(`Rigorup refused to ${what}: ${message.slice(0, 300)}`);
        }
        return Array.isArray(data) ? data : [];
    }
    /**
     * Every top-level question of a course (or of one sub-module) that is not archived, oldest first, with what the
     * audit checks. Read 1,000 at a time under the reviewer's own row rules, as the Question database reads them.
     */
    async listCourseQuestions(courseId, subModuleId = null) {
        const out = [];
        for (let offset = 0; ; offset += 1000) {
            const params = new URLSearchParams({
                select: QUESTION_COLUMNS,
                course_id: `eq.${courseId}`,
                parent_id: "is.null",
                status: "neq.archived",
                order: "created_at.asc,id.asc",
                limit: "1000",
                offset: String(offset),
            });
            if (subModuleId)
                params.set("sub_module_id", `eq.${subModuleId}`);
            const rows = await this.rest("questions", params, z.array(z.object({ id: z.string() }).loose()));
            out.push(...rows);
            if (rows.length < 1000)
                return out;
            if (out.length > 50_000)
                throw new UserFacingError("This course has more than 50,000 questions: audit it one sub-module at a time.");
        }
    }
    /** One question row with the audit's columns, or null when it is gone or this account cannot see it. */
    async getQuestionRow(id) {
        const rows = await this.rest("questions", new URLSearchParams({ select: QUESTION_COLUMNS, id: `eq.${id}`, limit: "1" }), z.array(z.object({ id: z.string() }).loose()));
        return rows[0] ?? null;
    }
    /** The shared reading passages of these ids, by id. */
    async getPassages(ids) {
        const out = new Map();
        for (let i = 0; i < ids.length; i += 100) {
            const params = new URLSearchParams({ select: "id,content", id: `in.(${ids.slice(i, i + 100).join(",")})` });
            for (const p of await this.rest("paragraph_questions", params, z.array(z.object({ id: z.string(), content: z.string().nullish() }))))
                out.set(p.id, p.content ?? "");
        }
        return out;
    }
    /**
     * Changes a question's own row as the Teacher dashboard's editor does, only if nobody saved it since it was read
     * (its updated_at is unchanged). Returns the saved row, or null when no row changed (saved by someone else since,
     * or this account may not change it).
     */
    async updateQuestionRow(id, updatedAt, patch) {
        const params = new URLSearchParams({ id: `eq.${id}`, updated_at: `eq.${updatedAt}`, select: QUESTION_COLUMNS });
        const rows = await this.restWrite("PATCH", "questions", params, patch, "change the question");
        return rows[0] ?? null;
    }
    /** Deletes a question's own row as the Question database's Delete does. Returns how many rows were deleted (0 or 1). */
    async deleteQuestionRow(id) {
        const params = new URLSearchParams({ id: `eq.${id}`, select: "id" });
        const rows = await this.restWrite("DELETE", "questions", params, undefined, "delete the question");
        return rows.length;
    }
    /** The ids of the course's questions that have parts (each part row points at its question with root_id). */
    async listPartRoots(courseId) {
        const roots = new Set();
        for (let offset = 0; ; offset += 1000) {
            const params = new URLSearchParams({ select: "root_id", course_id: `eq.${courseId}`, parent_id: "not.is.null", order: "id.asc", limit: "1000", offset: String(offset) });
            const rows = await this.rest("questions", params, z.array(z.object({ root_id: z.string().nullish() })));
            for (const r of rows)
                if (r.root_id)
                    roots.add(r.root_id);
            if (rows.length < 1000)
                return roots;
            if (offset > 500_000)
                return roots;
        }
    }
    /** These question rows (any course or status), by id: to tell a deleted question from an archived one. */
    async getQuestionRowsById(ids) {
        const out = new Map();
        for (let i = 0; i < ids.length; i += 100) {
            const params = new URLSearchParams({ select: QUESTION_COLUMNS, id: `in.(${ids.slice(i, i + 100).join(",")})` });
            for (const row of await this.rest("questions", params, z.array(z.object({ id: z.string() }).loose())))
                out.set(row.id, row);
        }
        return out;
    }
    /**
     * Deletes a question with its parts as the dashboard does (backend DELETE /api/questions/{id}, RPC
     * delete_question_tree). Returns {ok: true} or {ok: false, reason, message}.
     */
    async deleteQuestionTree(id) {
        const res = await this.call(`${this.deps.config.apiUrl}/api/questions/${encodeURIComponent(id)}`, () => ({ method: "DELETE" }), 60_000);
        const body = await readJson(res);
        if (res.ok)
            return { ok: true };
        const detail = body && typeof body === "object" ? body.detail : null;
        const reason = detail && typeof detail === "object" ? String(detail.reason ?? detail.message ?? "") : "";
        const messages = {
            question_in_use: "students have answered it or it is on a test, so Rigorup keeps it",
            question_in_live_assignment: "it is on a test that is live as an assignment",
            not_owner: "only the account that made it (or an admin) can delete it",
        };
        return { ok: false, reason, message: messages[reason] ?? backendDetail(body, `Rigorup refused (error ${res.status})`) };
    }
    /** The course's tests with what check_tests needs (any status but archived). */
    async listCourseTests(courseId) {
        const params = new URLSearchParams({ select: "id,description,status,type,test_data,metadata,time_limit_minutes,updated_at,created_by", course_id: `eq.${courseId}`, status: "neq.archived", order: "created_at.asc", limit: "5000" });
        return this.rest("test_papers_v2", params, z.array(z.object({ id: z.string(), description: z.string().nullish(), status: z.string().nullish(), type: z.string().nullish(), test_data: z.unknown(), metadata: z.unknown(), time_limit_minutes: z.number().nullish(), updated_at: z.string().nullish(), created_by: z.string().nullish() })));
    }
    /** Changes a test, only if nobody saved it since it was read. Returns the saved row, or null when no row changed. */
    async updateTest(id, courseId, updatedAt, patch) {
        const params = new URLSearchParams({ id: `eq.${id}`, course_id: `eq.${courseId}`, select: "id,updated_at" });
        if (updatedAt)
            params.set("updated_at", `eq.${updatedAt}`);
        // test_papers_v2 has no updated_at trigger: set it as the dashboard's test editor does, so the next guard works.
        const rows = await this.restWrite("PATCH", "test_papers_v2", params, { ...patch, updated_at: new Date().toISOString() }, "change the test");
        return rows[0] ?? null;
    }
    /** Downloads a saved question's picture from Rigorup storage (public links only), so the review can show it. */
    async downloadPicture(url) {
        const allowed = `${this.deps.config.supabaseUrl}/storage/v1/object/`;
        if (typeof url !== "string" || !url.startsWith(allowed))
            throw new UserFacingError("This picture link is not in Rigorup's storage.");
        let res;
        try {
            res = await this.fetch(url, { method: "GET", signal: AbortSignal.timeout(30_000) });
        }
        catch {
            throw new UserFacingError("Could not download the picture. Check your connection and try again.");
        }
        if (!res.ok)
            throw new UserFacingError(`The picture could not be downloaded (error ${res.status}).`);
        const data = Buffer.from(await res.arrayBuffer());
        if (data.length > 20_000_000)
            throw new UserFacingError("The picture is larger than 20 MB.");
        return data;
    }
    /** Sends once; on an expired sign-in, refreshes and sends once more. A second refusal signs the reviewer out. */
    async call(url, init, timeoutMs, auth = "backend") {
        let res = await this.send(url, init(), await this.deps.session.getAccessToken(), timeoutMs, auth);
        if (await isExpired(res, auth)) {
            res = await this.send(url, init(), await this.deps.session.forceRefresh(), timeoutMs, auth);
            if (await isExpired(res, auth)) {
                await this.deps.session.expire();
                throw new SignedOutError();
            }
        }
        return res;
    }
    async send(url, init, token, timeoutMs, auth) {
        const headers = {
            ...init.headers,
            Authorization: `Bearer ${token}`,
            Accept: "application/json",
        };
        if (auth !== "backend")
            headers.apikey = this.deps.config.supabaseAnonKey;
        try {
            return await this.fetch(url, { ...init, headers, signal: AbortSignal.timeout(timeoutMs) });
        }
        catch (error) {
            if (error instanceof Error && error.name === "TimeoutError") {
                throw new UserFacingError("Rigorup took too long to answer. Check the question database before saving again, in case it was saved.");
            }
            throw new UserFacingError("Could not reach Rigorup. Check your connection and try again.");
        }
    }
}
/** The columns the audit reads for each question (Supabase `questions`, db-reference.md section 14). */
export const QUESTION_COLUMNS = "id,title,content,question_type,difficulty,status,answer_options,correct_answers,explanation,image_url,module_id,sub_module_id,micro_module_id,tags_jsonb,paragraph_id,points,marking_scheme,course_id,created_by,created_at,updated_at";
/** " (Week 3 test)" when Rigorup refused a change because the question is on a live assignment (migration 54), else null. */
function liveLock(body) {
    if (!body || typeof body !== "object")
        return null;
    if (body.code !== "PT409" && body.message !== "question_in_live_assignment")
        return null;
    try {
        const titles = [...new Set((JSON.parse(body.details ?? "{}").assignments ?? []).map((a) => a?.title).filter(Boolean))];
        return titles.length ? ` (${titles.slice(0, 3).join(", ")})` : "";
    }
    catch {
        return "";
    }
}
/** The backend answers 401. Storage answers 400/401/403 with a JWT message. */
async function isExpired(res, auth) {
    if (res.status === 401)
        return true;
    if (auth !== "storage" || (res.status !== 400 && res.status !== 403))
        return false;
    const text = await res.clone().text().catch(() => "");
    return /jwt|exp claim|invalid compact/i.test(text);
}
/** POST /tree and PATCH /parts answer the same way. A refusal (403/404/409/422) comes back as problems. */
async function treeOutcome(res) {
    const body = await readJson(res);
    if (res.ok) {
        const parsed = treeOkSchema.safeParse(body);
        if (!parsed.success)
            throw new UserFacingError("Rigorup saved a question but sent an unexpected answer. Check the question database before saving again.");
        return { ok: true, id: parsed.data.tree?.id ?? null, created: parsed.data.created !== false, warnings: (parsed.data.warnings ?? []).map(warningText) };
    }
    if ([403, 404, 409, 422].includes(res.status)) {
        const detail = detailObject(body);
        const errors = z.array(problemErrorSchema).safeParse(detail?.errors);
        const reason = typeof detail?.reason === "string" ? detail.reason : undefined;
        const message = typeof detail?.message === "string" ? detail.message : reason ? (REASONS[reason] ?? reason) : backendDetail(body, `Rigorup refused the question (${res.status}).`);
        return { ok: false, problems: errors.success ? errors.data : [], message, ...(reason ? { reason } : {}) };
    }
    throw new UserFacingError(backendDetail(body, `Rigorup returned an error (${res.status}).`));
}
/** Every word must be in the title (PostgREST ilike, words cleaned by searchWords). */
function titleFilter(params, text) {
    const words = searchWords(text);
    if (words.length)
        params.set("and", `(${words.map((w) => `title.ilike.*${w}*`).join(",")})`);
}
function jsonInit(body) {
    return { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } };
}
