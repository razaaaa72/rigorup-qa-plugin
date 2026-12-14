import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { envLine } from "./config.js";
import { SignedOutError, UserFacingError } from "./errors.js";
import { AUDIT_RULES, CONFIRM_RULES, qaCoursePrompt, REPLACEMENT_RULES, SERVER_INSTRUCTIONS, TEST_RULES } from "./guidance.js";
import { MAX_PAGES_TEXT_ONLY, MAX_PAGES_WITH_IMAGES, normalisePdfPath, readPdf } from "./pdf/reader.js";
import { drawPicture, MAX_SVG_LENGTH } from "./pictures/draw.js";
import { blindSheet, fullSheet, PAGE, recordBlind, settle, stageOf, validateCheck, validateConfirmation } from "./qa/audit.js";
import { CATEGORIES, courseIndex, isChoice } from "./qa/checks.js";
import { counts, writeReport } from "./qa/report.js";
import { applyFixes, checkTests, finishAudit, loadRow, loadRows, newAudit, openIds, openWork, pictures, replaceItems, restart, saveReplacements } from "./qa/service.js";
import { listAudits, loadAudit, newCode, saveAudit } from "./qa/state.js";
export const VERSION = "1.0.1";
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
/** The id in a pasted link or id, or null when there is none (then it is a name). */
export function idIn(input) {
    return UUID.exec(input)?.[0].toLowerCase() ?? null;
}
export function courseLine(c) {
    const facts = [c.board, c.qualification, c.tier, c.subject].filter((f) => f && f.trim()).join(", ");
    return `- ${c.title?.trim() || "(no title)"}${facts ? ` (${facts})` : ""}${c.status ? `, ${c.status}` : ""} [${c.id}]`;
}
/** A course from its link, id or name: an exact title wins; otherwise several matches are listed to ask the reviewer. */
export async function resolveCourse(ctx, input) {
    const id = idIn(input);
    if (id)
        return id;
    const org = await signedInOrg(ctx);
    const rows = await ctx.api.findCourses(org, input);
    const wanted = input.trim().toLowerCase();
    const exact = rows.filter((r) => r.title?.trim().toLowerCase() === wanted);
    if (exact.length === 1)
        return exact[0].id;
    if (rows.length === 1)
        return rows[0].id;
    if (!rows.length)
        throw new UserFacingError(`No course of this account's school has a title with "${input.trim().slice(0, 100)}". Check the name, or paste the course link from the Teacher dashboard.`);
    throw new UserFacingError([`${rows.length}${rows.length === 20 ? "+" : ""} courses match "${input.trim().slice(0, 100)}". Ask the reviewer which one, then send its id:`, ...rows.map(courseLine)].join("\n"));
}
function headerFor(getContext) {
    try {
        return envLine(getContext().config);
    }
    catch {
        return "Rigorup (not set up)";
    }
}
async function run(getContext, work, notice) {
    const update = notice?.();
    const header = update ? `${headerFor(getContext)}\n${update}` : headerFor(getContext);
    try {
        const out = await work(getContext());
        if (typeof out === "string")
            return { content: [{ type: "text", text: `${header}\n\n${out}` }] };
        return {
            content: [
                { type: "text", text: `${header}\n\n${out.text}` },
                ...out.images.map((i) => ({ type: "image", data: i.data.toString("base64"), mimeType: i.mimeType })),
            ],
        };
    }
    catch (error) {
        const message = error instanceof UserFacingError || error instanceof RangeError
            ? error.message
            : "Something went wrong in the Rigorup QA plugin. Try again; if it keeps failing, restart your AI tool.";
        if (!(error instanceof UserFacingError))
            console.error("[rigorup-qa]", error instanceof Error ? `${error.name}: ${error.message}` : "error");
        return { content: [{ type: "text", text: `${header}\n\n${message}` }], isError: true };
    }
}
async function signedInOrg(ctx) {
    const status = await ctx.session.status();
    if (!status.signedIn)
        throw new SignedOutError("Not signed in to Rigorup. Run sign_in first.");
    const org = status.profile.organizationId;
    if (!org)
        throw new UserFacingError("This account has no organisation. Sign in with your Rigorup academic team account.");
    return status.profile;
}
const apiHost = (config) => {
    try {
        return new URL(config.apiUrl).host;
    }
    catch {
        return String(config.apiUrl);
    }
};
/** One audit at a time per code in this process, so two calls never overwrite each other's work. */
const queues = new Map();
async function withAudit(ctx, code, work) {
    const key = String(code ?? "").trim().toLowerCase();
    const before = queues.get(key) ?? Promise.resolve();
    const job = before.then(async () => {
        const audit = await loadAudit(ctx.config.stateDir, key);
        if (audit.api_host && audit.api_host !== apiHost(ctx.config))
            throw new UserFacingError(`Audit ${audit.code} was made on another Rigorup environment (${audit.env}); these tools use ${ctx.config.env}. Use the matching plugin set-up.`);
        return work(audit, courseIndex(audit.tree));
    });
    queues.set(key, job.catch(() => undefined));
    return job;
}
const plural = (n, word, many = `${word}s`) => `${n} ${n === 1 ? word : many}`;
/** Where the audit stands and what to call next. */
function statusText(audit) {
    const c = counts(audit);
    const replacements = audit.items.filter((it) => it.role === "replacement" && it.active);
    const loop = audit.items.filter((it) => it.active && ["blind", "check"].includes(stageOf(it))).length;
    const confirm = audit.items.filter((it) => it.active && stageOf(it) === "confirm").length;
    const lines = [
        `Audit ${audit.code}: ${audit.course_name}${audit.sub_module_title ? `, sub-module ${audit.sub_module_title}` : ""}. Started ${audit.created_at.slice(0, 16).replace("T", " ")} UTC.`,
        `${plural(c.originals.length, "question")}: ${c.stages.clean ?? 0} with no problems, ${c.stages.flagged ?? 0} with problems, ${(c.stages.blind ?? 0) + (c.stages.check ?? 0) + (c.stages.confirm ?? 0)} not finished${c.stages.inactive ? `, ${c.stages.inactive} replaced, removed or gone` : ""}.`,
    ];
    if (replacements.length)
        lines.push(`${plural(replacements.length, "replacement draft")}: ${replacements.filter((r) => stageOf(r) === "clean").length} checked with no problems, ${replacements.filter((r) => stageOf(r) === "flagged").length} failed the check, ${replacements.filter((r) => ["blind", "check", "confirm"].includes(stageOf(r))).length} waiting for the check.`);
    if (audit.report_path)
        lines.push(`Report: ${audit.report_path}`);
    lines.push(`Decisions: ${c.decided.approve} approved, ${c.decided.replace} replace instead, ${c.decided.remove} remove, ${c.decided.reject} rejected, ${c.decided.pending} waiting.`);
    let next;
    if (loop)
        next = `audit_questions with code "${audit.code}" (${plural(loop, "question")} still to solve and check).`;
    else if (confirm)
        next = `confirm_flags with code "${audit.code}" (${plural(confirm, "question")} with problems to confirm).`;
    else if (!audit.report_at || (audit.findings_at && audit.findings_at > audit.report_at))
        next = `write_report with code "${audit.code}", then ask the reviewer to check it.`;
    else if (c.decided.pending)
        next = "the reviewer's decisions on the report: send them with decide_findings.";
    else {
        const open = openWork(audit);
        const fixes = open.some((l) => /apply_fixes/.test(l));
        const reps = open.some((l) => /save_replacements/.test(l));
        const ready = open.some((l) => /finish_audit/.test(l));
        next = fixes ? `apply_fixes with code "${audit.code}".` : reps ? `save_replacements for the approved replacements (audit_status lists them).` : ready ? "the reviewer's look at the replacement drafts on the dashboard, then finish_audit with reviewer_checked true." : open.length ? open[0] : audit.finished_at ? `nothing: the audit is finished. Run check_tests on the course.` : `finish_audit with code "${audit.code}" to close the audit, then check_tests.`;
    }
    lines.push(`Next: ${next}`);
    return lines.join("\n");
}
const correctionSchema = z
    .object({
    title: z.string().max(300).optional(),
    content: z.string().max(30000).optional(),
    options: z.array(z.string().max(3000)).max(8).optional().describe("Every option's text, in saved order A, B, C, D."),
    correct: z.string().max(20).optional().describe('Saved letters of the correct option(s), e.g. "C" (or "A, D" for multi-select).'),
    explanation: z.string().max(30000).optional(),
    difficulty: z.enum(["easy", "medium", "hard"]).optional(),
    sub_module_id: z.string().max(100).optional().describe("From get_course_tree."),
    micro_module_id: z.string().max(100).nullable().optional(),
})
    .describe("Only the fields that change, as they should be.");
const issueSchema = z.object({
    category: z.string().max(80).describe(`One of: ${CATEGORIES.join("; ")}.`),
    severity: z.enum(["critical", "major", "minor"]),
    issue: z.string().max(3000).describe("Exactly what is wrong."),
    evidence: z.string().max(3000).describe("Your working, the syllabus section, the exact wrong text, or the duplicate's id."),
    correction_text: z.string().max(3000).optional().describe('What it should say. Required for action "edit".'),
});
const axisSchema = z
    .object({
    label: z.string().min(1).max(60).describe('Quantity and unit, e.g. "Temperature / °C".'),
    min: z.number(),
    max: z.number(),
    step: z.number().positive().optional(),
})
    .describe("An axis: label, min, max (and step).");
const panelSchema = z
    .object({
    kind: z.enum(["line_graph", "bar_chart", "diagram"]),
    title: z.string().max(80).optional(),
    x_axis: axisSchema.optional(),
    y_axis: axisSchema.optional(),
    lines: z.array(z.object({ label: z.string().max(30).optional(), points: z.array(z.object({ x: z.number(), y: z.number() })).min(2).max(80) })).min(1).max(4).optional(),
    x_label: z.string().max(60).optional(),
    bars: z.array(z.object({ label: z.string().min(1).max(30), value: z.number() })).min(2).max(12).optional(),
    svg: z.string().max(MAX_SVG_LENGTH).optional().describe("diagram only: SVG with a viewBox, black lines, shapes and text."),
})
    .loose();
const code = z.string().min(1).max(40).describe('The audit code, e.g. "qa-1a2b3c".');
const course = z.string().min(1).max(2000).describe("Course name (as on the Teacher dashboard), link or id.");
const MAX_PAGE_CHARS = 30_000;
const LOAD_FLAGS = ["in_use", "locked", "live_assignments"];
const NOISE = ["organization_id", "course_id", "user_id", "created_by", "created_at", "updated_at"];
const without = (tree, keys) => Object.fromEntries(Object.entries(tree).filter(([k]) => !keys.includes(k)));
const FIX_HINTS = {
    stale: "Someone saved this question after you opened it. Call get_question again, apply the fix to the new version and send it again.",
    question_in_use: "Students have answered this question: change only text, model answers and mark schemes, not marks or parts.",
    question_in_live_assignment: "It is on a live assignment. Tell the reviewer; it can be fixed after the assignment closes.",
};
export function createServer(getContext, updates) {
    const server = new McpServer({ name: "rigorup-qa", version: VERSION }, { instructions: SERVER_INSTRUCTIONS });
    const runTool = (work) => run(getContext, work, () => updates?.takeNotice() ?? null);
    let activeLogin = null;
    // ---------------------------------------------------------------------------------------------------------
    // Sign-in and course.
    server.registerTool("sign_in", {
        title: "Sign in to Rigorup",
        description: "Opens a Rigorup sign-in page in the reviewer's browser. The reviewer types their password there, never in chat. Returns at once; call whoami after the reviewer says they have signed in. Shared with the Rigorup plugin: signing in to one signs in both.",
        annotations: { openWorldHint: true },
    }, () => runTool(async (ctx) => {
        if (!activeLogin) {
            const login = await ctx.startLogin();
            activeLogin = login;
            void login.done.then(() => {
                if (activeLogin === login)
                    activeLogin = null;
            });
        }
        ctx.openBrowser(activeLogin.url);
        return `A sign-in page is open in the browser. If it did not open, open this link on this computer:\n${activeLogin.url}\n\nAsk the reviewer to sign in there with their Rigorup academic team account, then call whoami. The page closes after 5 minutes.`;
    }));
    server.registerTool("whoami", {
        title: "Who is signed in",
        description: "Shows which Rigorup account and environment the tools use, and whether a plugin update is out.",
        annotations: { readOnlyHint: true },
    }, () => run(getContext, async (ctx) => {
        const status = await ctx.session.status();
        if (!status.signedIn)
            return "Not signed in. Call sign_in.";
        const p = status.profile;
        return `Signed in as ${p.email ?? p.phone ?? p.userId} (${p.role}).`;
    }, () => updates?.takeNotice(true) ?? null));
    server.registerTool("sign_out", {
        title: "Sign out of Rigorup",
        description: "Signs out and removes the saved sign-in from this computer (for the Rigorup plugin too).",
        annotations: { destructiveHint: false, idempotentHint: true },
    }, () => runTool(async (ctx) => {
        activeLogin?.close();
        activeLogin = null;
        await ctx.session.signOut();
        return "Signed out. The saved sign-in was removed from this computer.";
    }));
    server.registerTool("find_course", {
        title: "Find a course by name",
        description: "Lists the courses of the reviewer's school whose title has every word given, with their ids.",
        inputSchema: { name: z.string().min(1).max(200).describe('Part of the course title, e.g. "IGCSE Biology".') },
        annotations: { readOnlyHint: true, openWorldHint: true },
    }, ({ name }) => runTool(async (ctx) => {
        const profile = await signedInOrg(ctx);
        const rows = await ctx.api.findCourses(profile.organizationId, name);
        if (!rows.length)
            return `No course of this account's school has a title with "${name.trim()}". Try fewer words.`;
        return [`${rows.length}${rows.length === 20 ? "+ (first 20)" : ""} courses:`, ...rows.map(courseLine)].join("\n");
    }));
    server.registerTool("get_course_tree", {
        title: "Get course topics",
        description: "Lists a course's modules, sub-modules and micro-modules with their ids (for a topic correction: sub_module_id, micro_module_id).",
        inputSchema: { course },
        annotations: { readOnlyHint: true, openWorldHint: true },
    }, ({ course }) => runTool(async (ctx) => {
        const tree = await ctx.api.getCourseTree(await resolveCourse(ctx, course));
        const lines = [`Course: ${tree.course_name ?? "(no title)"} [${tree.course_id}]`, ""];
        for (const m of tree.modules) {
            lines.push(`- Module: ${m.title ?? "(no title)"} [${m.id}]`);
            for (const s of m.sub_modules) {
                lines.push(`  - Sub-module: ${s.title ?? "(no title)"} [${s.id}]`);
                for (const mm of s.micro_modules)
                    lines.push(`    - Micro-module: ${mm.title ?? "(no title)"} [${mm.id}]`);
            }
        }
        return lines.join("\n");
    }));
    server.registerTool("read_pdf", {
        title: "Read a PDF",
        description: `Reads pages of a PDF on this computer (the course's official syllabus): the text of each page and, with images=true, a picture of each page. Up to ${MAX_PAGES_WITH_IMAGES} pages with images or ${MAX_PAGES_TEXT_ONLY} without per call; call again with the next from_page for more.`,
        inputSchema: {
            path: z.string().min(1).max(2000).describe("Full path of the PDF on this computer."),
            from_page: z.number().int().min(1).default(1),
            to_page: z.number().int().min(1).optional(),
            images: z.boolean().default(false).describe("Include a picture of each page."),
        },
        annotations: { readOnlyHint: true },
    }, (args) => runTool(async () => {
        const read = await readPdf(args.path, args.from_page, args.to_page, args.images);
        const first = read.pages[0].number;
        const last = read.pages.at(-1).number;
        const text = [
            `${read.path}: pages ${first}–${last} of ${read.pageCount}.${last < read.pageCount ? ` Next: from_page ${last + 1}.` : ""}`,
            ...read.pages.map((p) => `\n--- Page ${p.number} ---\n${p.text || "(no text on this page: it may be a scan; use images true)"}`),
        ].join("\n");
        const images = read.pages.flatMap((p) => (p.image ? [{ data: p.image, mimeType: "image/jpeg" }] : []));
        return images.length ? { text: `${text}\n\nThe page pictures follow in page order.`, images } : text;
    }));
    // ---------------------------------------------------------------------------------------------------------
    // The audit.
    server.registerTool("start_audit", {
        title: "Start a QA audit of a course",
        description: "Loads every question of a course (or of one sub-module) that is not archived, checks each in code (structure, answer key, KaTeX rendering, tags, topic, exact duplicates), and gives an audit code. Then run the audit loop: audit_questions → submit_answers → submit_checks. Read the syllabus PDF with read_pdf first. Changes nothing in Rigorup.",
        inputSchema: {
            course,
            syllabus_pdf: z.string().max(2000).optional().describe("Full path of the course's official syllabus PDF."),
            sub_module: z.string().max(300).optional().describe("Only this sub-module (its name or id)."),
            new_audit: z.boolean().default(false).describe("true: start again even though an unfinished audit of this course is on this computer."),
        },
        annotations: { readOnlyHint: true, openWorldHint: true },
    }, (args) => runTool(async (ctx) => {
        const profile = await signedInOrg(ctx);
        const courseId = await resolveCourse(ctx, args.course);
        const tree = await ctx.api.getCourseTree(courseId);
        const index = courseIndex(tree);
        let sub = null;
        if (args.sub_module?.trim()) {
            const wanted = args.sub_module.trim().toLowerCase();
            const id = idIn(wanted);
            const matches = [...index.subs.values()].filter((s) => s.id === id || s.title.toLowerCase() === wanted);
            if (matches.length !== 1)
                throw new UserFacingError(`${matches.length ? "Several" : "No"} sub-modules of ${tree.course_name} match "${args.sub_module.trim()}". Send its id from get_course_tree.`);
            sub = matches[0];
        }
        let syllabus = null;
        if (args.syllabus_pdf?.trim()) {
            try {
                syllabus = normalisePdfPath(args.syllabus_pdf);
            }
            catch (error) {
                throw new UserFacingError(`The syllabus PDF path is not usable: ${error instanceof Error ? error.message : "check it"}.`);
            }
        }
        if (!args.new_audit) {
            const open = (await listAudits(ctx.config.stateDir)).filter((a) => a.course_id === courseId && !a.finished_at && (a.sub_module_id ?? null) === (sub?.id ?? null));
            if (open.length)
                throw new UserFacingError(`An unfinished audit of this course is already on this computer: ${open.map((a) => `${a.code} (started ${a.created_at.slice(0, 10)})`).join(", ")}. Continue it with audit_status and audit_questions, or call start_audit with new_audit true to start again.`);
        }
        const rows = await loadRows(ctx, courseId, sub?.id ?? null);
        if (!rows.length)
            return `${tree.course_name} has no questions${sub ? ` in ${sub.title}` : ""} that are not archived. Nothing to audit.`;
        const audit = newAudit({ code: newCode(), courseTree: tree, rows, subModule: sub, syllabusPdf: syllabus, env: ctx.config.env, apiHost: apiHost(ctx.config), who: profile.email ?? profile.userId });
        await saveAudit(ctx.config.stateDir, audit);
        const kinds = {};
        for (const it of audit.items)
            kinds[it.kind] = (kinds[it.kind] ?? 0) + 1;
        const found = audit.items.filter((it) => it.auto.length).length;
        const byCategory = new Map();
        for (const it of audit.items)
            for (const f of it.auto)
                byCategory.set(f.category, (byCategory.get(f.category) ?? 0) + 1);
        return [
            `Audit ${audit.code} started: ${tree.course_name}${sub ? `, sub-module ${sub.title}` : ""}.`,
            `${plural(audit.items.length, "question")}: ${kinds.mcq ?? 0} multiple choice, ${kinds.multi ?? 0} multi-select, ${kinds.written ?? 0} written, ${kinds.tree ?? 0} with parts.`,
            `Found in code so far: ${found} question${found === 1 ? "" : "s"} with problems${byCategory.size ? ` (${[...byCategory.entries()].map(([k, v]) => `${k}: ${v}`).join("; ")})` : ""}. Every question is still solved and checked by you.`,
            syllabus ? `Syllabus PDF: ${syllabus}. Read it with read_pdf now if you have not.` : "No syllabus PDF: judge the syllabus against the course's current official syllabus (board, qualification, tier, code), and say so in the report.",
            `The audit is kept on this computer: in a new chat, audit_status lists it.`,
            "",
            `Next: audit_questions with code "${audit.code}".`,
            "",
            AUDIT_RULES,
        ].join("\n");
    }));
    server.registerTool("audit_status", {
        title: "Where an audit stands",
        description: "Without a code: lists the audits on this computer. With a code: how far it got and what to call next. Use it to continue an audit in a new chat.",
        inputSchema: { code: code.optional() },
        annotations: { readOnlyHint: true },
    }, (args) => runTool(async (ctx) => {
        if (!args.code) {
            const audits = await listAudits(ctx.config.stateDir);
            if (!audits.length)
                return "No audits on this computer. Start one with start_audit.";
            return ["Audits on this computer (newest first):", ...audits.slice(0, 30).map((a) => `- ${a.code}: ${a.course_name}${a.sub_module_title ? `, ${a.sub_module_title}` : ""} (${a.env}), started ${String(a.created_at).slice(0, 10)}, ${a.finished_at ? "finished" : "not finished"}`)].join("\n");
        }
        return withAudit(ctx, args.code, async (audit) => {
            const lines = [statusText(audit)];
            const reps = replaceItems(audit).filter((it) => {
                const rep = it.replacement ? audit.items[it.replacement - 1] : null;
                return !rep?.active || stageOf(rep) === "flagged";
            });
            if (reps.length)
                lines.push("", "Replacements to write (save_replacements):", ...reps.map((it) => `- Sr ${it.sr} = Q${it.number} [${it.id}]: ${it.finding.correction?.difficulty ?? it.row.difficulty ?? "?"}, ${String(it.row.content ?? "").replace(/\s+/g, " ").slice(0, 160)}\n  Its problems: ${it.finding.issues.map((i) => `${i.category}: ${i.issue}`).join(" | ").slice(0, 400)}`), "", REPLACEMENT_RULES);
            const open = openWork(audit);
            if (open.length)
                lines.push("", "Still open:", ...open.slice(0, 40).map((l) => `- ${l}`));
            return lines.join("\n");
        });
    }));
    server.registerTool("audit_questions", {
        title: "Next questions of the audit",
        description: `Shows the next questions of the audit (up to ${PAGE}). New ones come without their answer keys or explanations, with the options in a new order under new letters: solve each, then send submit_answers. Questions already answered come with everything: check them and send submit_checks.`,
        inputSchema: { code },
        annotations: { readOnlyHint: true, openWorldHint: true },
    }, (args) => runTool(async (ctx) => withAudit(ctx, args.code, async (audit, index) => {
        await signedInOrg(ctx);
        const course = `Course: ${audit.course_name}. Syllabus: ${audit.syllabus_pdf ? `${audit.syllabus_pdf} (read it with read_pdf if you have not in this chat)` : "the course's current official syllabus"}.`;
        const checking = audit.items.filter((it) => it.active && stageOf(it) === "check");
        const blind = audit.items.filter((it) => it.active && stageOf(it) === "blind");
        const images = [];
        if (checking.length) {
            const page = [];
            let size = 0;
            for (const item of checking) {
                if (page.length >= PAGE || (page.length && size > MAX_PAGE_CHARS))
                    break;
                const text = fullSheet(item, index, await pictures(ctx, item, images));
                page.push(text);
                size += text.length;
            }
            const text = [
                `Audit ${audit.code}: ${page.length} answered question${page.length === 1 ? "" : "s"} to check in full (${checking.length} waiting).`,
                course,
                `Check each by the rules below and send submit_checks with code "${audit.code}" and one check per question.`,
                "",
                page.join("\n\n"),
                "",
                AUDIT_RULES,
            ].join("\n");
            return images.length ? { text: `${text}\n\nThe pictures follow in order.`, images } : text;
        }
        if (!blind.length) {
            const confirm = audit.items.filter((it) => it.active && stageOf(it) === "confirm").length;
            return confirm ? `Every question is solved and checked. ${plural(confirm, "question")} with problems you raised must be confirmed: call confirm_flags with code "${audit.code}".` : `Every question is solved and checked. ${statusText(audit)}`;
        }
        const page = [];
        let size = 0;
        for (const item of blind) {
            if (page.length >= PAGE || (page.length && size > MAX_PAGE_CHARS))
                break;
            const text = blindSheet(item, await pictures(ctx, item, images));
            item.shown_round = item.round;
            page.push(text);
            size += text.length;
        }
        await saveAudit(ctx.config.stateDir, audit);
        const done = audit.items.filter((it) => ["clean", "flagged", "inactive", "confirm"].includes(stageOf(it))).length;
        const text = [
            `Audit ${audit.code}: ${page.length} question${page.length === 1 ? "" : "s"} to solve (${blind.length} left; ${done} of ${audit.items.length} done). Answer keys and explanations are hidden; the options are in a new order under new letters.`,
            course,
            "Solve each from only what is shown, as a careful top student would, working every step. Do not guess and do not look for the key.",
            `Then call submit_answers with code "${audit.code}" and one answer per question: {"number": 12, "choice": "Q"} (every correct letter for multi-select, e.g. "P, S"); {"number": 13, "answer": "..."} for a written answer or a question with parts (briefly, each part); or "choice": "unclear" with a note saying why (a picture is unreadable, no option fits, two fit).`,
            "",
            page.join("\n\n"),
        ].join("\n");
        return images.length ? { text: `${text}\n\nThe pictures follow in order.`, images } : text;
    })));
    server.registerTool("submit_answers", {
        title: "Send your blind answers",
        description: "Records your answers to the questions audit_questions showed, compares each with the saved key, and shows each question in full for its check.",
        inputSchema: {
            code,
            answers: z
                .array(z.object({
                number: z.number().int().min(1),
                choice: z.string().max(40).optional().describe('The letter(s) you chose, or "unclear".'),
                answer: z.string().max(4000).optional().describe("A written answer (or each part's), briefly."),
                note: z.string().max(1000).optional(),
            }))
                .min(1)
                .max(20),
        },
        annotations: { readOnlyHint: true },
    }, (args) => runTool(async (ctx) => withAudit(ctx, args.code, async (audit, index) => {
        const recorded = [];
        const problems = [];
        for (const answer of args.answers) {
            const item = audit.items[answer.number - 1];
            if (!item || !item.active) {
                problems.push(`Q${answer.number}: not a question of this audit that is waiting for an answer.`);
                continue;
            }
            if (stageOf(item) !== "blind") {
                problems.push(`Q${answer.number}: already answered.`);
                continue;
            }
            if (item.shown_round !== item.round) {
                problems.push(`Q${answer.number}: not shown yet; call audit_questions.`);
                continue;
            }
            try {
                recordBlind(item, answer);
                recorded.push(item);
            }
            catch (error) {
                problems.push(error instanceof UserFacingError ? error.message : `Q${answer.number}: not recorded.`);
            }
        }
        await saveAudit(ctx.config.stateDir, audit);
        const sheets = recorded.map((item) => fullSheet(item, index, item.row.image_url || item.row.has_parts ? ["Picture: as shown with the question above."] : []));
        const lines = [`Recorded ${plural(recorded.length, "answer")}.`];
        if (problems.length)
            lines.push("Not recorded:", ...problems.map((p) => `- ${p}`));
        if (recorded.length) {
            lines.push("", `Now check each in full and send submit_checks with code "${audit.code}" and one check per question, e.g.`, `{"number": ${recorded[0].number}, "syllabus": "in", "syllabus_point": "4.2 Describe ... (quoted)", "issues": []}`, `{"number": ${recorded[0].number}, "syllabus": "in", "syllabus_point": "...", "issues": [{"category": "Incorrect Answer", "severity": "critical", "issue": "...", "evidence": "your working ..."}], "action": "fix", "correction": {"correct": "C", "explanation": "Step 1: ..."}}`, "", sheets.join("\n\n"), "", AUDIT_RULES);
        }
        return lines.join("\n");
    })));
    server.registerTool("submit_checks", {
        title: "Send your full checks",
        description: "Records your full check of each answered question. A check that breaks the rules is refused with the reason; send it again corrected. A fix is applied in code to make sure it clears every finding before it is accepted.",
        inputSchema: {
            code,
            checks: z
                .array(z.object({
                number: z.number().int().min(1),
                syllabus: z.enum(["in", "out"]),
                syllabus_point: z.string().max(600).optional().describe('Required for "in": the syllabus statement it tests, quoted with its section number.'),
                issues: z.array(issueSchema).max(12).default([]),
                action: z.enum(["fix", "replace", "remove", "edit", "rewrite"]).optional().describe("Required when there is a problem."),
                correction: correctionSchema.optional(),
                key_note: z.string().max(2000).optional().describe("When your blind answer differed from the key and there is no issue: why the key is right, with working."),
            }))
                .min(1)
                .max(20),
        },
        annotations: { readOnlyHint: true },
    }, (args) => runTool(async (ctx) => withAudit(ctx, args.code, async (audit, index) => {
        const accepted = [];
        const problems = [];
        for (const check of args.checks) {
            const item = audit.items[check.number - 1];
            if (!item || !item.active || stageOf(item) !== "check") {
                problems.push(`Q${check.number}: ${item && stageOf(item) === "blind" ? "answer it blind first (audit_questions, submit_answers)" : "not waiting for a check"}.`);
                continue;
            }
            try {
                item.check = validateCheck(item, check, index);
                item.confirm = null;
                settle(audit, item);
                accepted.push(item);
            }
            catch (error) {
                problems.push(`Q${check.number}, not accepted:\n${error instanceof UserFacingError ? error.message : "it could not be read"}`);
            }
        }
        await saveAudit(ctx.config.stateDir, audit);
        const clean = accepted.filter((it) => stageOf(it) === "clean").length;
        const flagged = accepted.filter((it) => stageOf(it) !== "clean").length;
        const lines = [`Accepted ${plural(accepted.length, "check")}: ${clean} with no problems, ${flagged} with problems.`];
        if (problems.length)
            lines.push("", "Send these again, corrected:", ...problems.map((p) => `- ${p}`));
        const left = audit.items.filter((it) => it.active && ["blind", "check"].includes(stageOf(it))).length;
        lines.push("", left ? `Next: audit_questions with code "${audit.code}" (${plural(left, "question")} left).` : `Every question is solved and checked. Next: confirm_flags with code "${audit.code}".`);
        return lines.join("\n");
    })));
    server.registerTool("confirm_flags", {
        title: "Confirm the problems you raised",
        description: "Shows each question you raised a problem on again, on its own, with your problems numbered. Check each again from scratch, then send submit_confirmations.",
        inputSchema: { code },
        annotations: { readOnlyHint: true, openWorldHint: true },
    }, (args) => runTool(async (ctx) => withAudit(ctx, args.code, async (audit, index) => {
        const waiting = audit.items.filter((it) => it.active && stageOf(it) === "confirm");
        if (!waiting.length)
            return `Nothing to confirm. ${statusText(audit)}`;
        const images = [];
        const page = [];
        let size = 0;
        for (const item of waiting) {
            if (page.length >= PAGE || (page.length && size > MAX_PAGE_CHARS))
                break;
            const lines = [fullSheet(item, index, await pictures(ctx, item, images)), "Problems you raised:"];
            item.check.issues.forEach((i, n) => lines.push(`  ${n + 1}. ${i.category} | ${i.severity}: ${i.issue}\n     Evidence: ${i.evidence}${i.correction_text ? `\n     Correction: ${i.correction_text}` : ""}`));
            lines.push(`Your action: ${item.check.action ?? "(none)"}${item.check.correction ? `; correction: ${JSON.stringify(item.check.correction)}` : ""}`);
            const text = lines.join("\n");
            page.push(text);
            size += text.length;
        }
        const text = [
            `Audit ${audit.code}: ${page.length} question${page.length === 1 ? "" : "s"} to confirm (${waiting.length} waiting).`,
            CONFIRM_RULES,
            `Send submit_confirmations with code "${audit.code}", e.g. {"number": 12, "keep": [1], "drop": [{"index": 2, "reason": "..."}]} (with action and correction when they change).`,
            "",
            page.join("\n\n"),
        ].join("\n");
        return images.length ? { text: `${text}\n\nThe pictures follow in order.`, images } : text;
    })));
    server.registerTool("submit_confirmations", {
        title: "Send your confirmations",
        description: "Keeps or withdraws each problem you raised, with a reason for each one withdrawn.",
        inputSchema: {
            code,
            confirmations: z
                .array(z.object({
                number: z.number().int().min(1),
                keep: z.array(z.number().int().min(1)).default([]),
                drop: z.array(z.object({ index: z.number().int().min(1), reason: z.string().max(2000) })).default([]),
                action: z.enum(["fix", "replace", "remove", "edit", "rewrite"]).optional(),
                correction: correctionSchema.optional(),
                syllabus_point: z.string().max(600).optional().describe("When you withdraw an out-of-syllabus problem: the syllabus statement it tests."),
            }))
                .min(1)
                .max(20),
        },
        annotations: { readOnlyHint: true },
    }, (args) => runTool(async (ctx) => withAudit(ctx, args.code, async (audit, index) => {
        let kept = 0;
        let cleared = 0;
        const problems = [];
        for (const c of args.confirmations) {
            const item = audit.items[c.number - 1];
            if (!item || !item.active || stageOf(item) !== "confirm") {
                problems.push(`Q${c.number}: not waiting for a confirmation.`);
                continue;
            }
            try {
                item.confirm = validateConfirmation(item, c, index);
                settle(audit, item);
                if (stageOf(item) === "clean")
                    cleared += 1;
                else
                    kept += 1;
            }
            catch (error) {
                problems.push(`Q${c.number}, not accepted:\n${error instanceof UserFacingError ? error.message : "it could not be read"}`);
            }
        }
        await saveAudit(ctx.config.stateDir, audit);
        const lines = [`Confirmed: ${kept} still with problems, ${cleared} with none left.`];
        if (problems.length)
            lines.push("", "Send these again, corrected:", ...problems.map((p) => `- ${p}`));
        const waiting = audit.items.filter((it) => it.active && stageOf(it) === "confirm").length;
        lines.push("", waiting ? `Next: confirm_flags with code "${audit.code}" (${waiting} left).` : `Next: ${statusText(audit).split("\n").at(-1).replace(/^Next: /, "")}`);
        return lines.join("\n");
    })));
    server.registerTool("recheck_questions", {
        title: "Check questions again",
        description: "Reads questions of the audit again from Rigorup (after an edit by hand, for instance) and puts them back into the audit loop: solved blind and checked again.",
        inputSchema: { code, numbers: z.array(z.number().int().min(1)).min(1).max(200).describe("Their Q numbers in the audit.") },
        annotations: { readOnlyHint: true, openWorldHint: true },
    }, (args) => runTool(async (ctx) => withAudit(ctx, args.code, async (audit, index) => {
        await signedInOrg(ctx);
        const lines = [];
        for (const n of [...new Set(args.numbers)]) {
            const item = audit.items[n - 1];
            if (!item || !item.active) {
                lines.push(`- Q${n}: not an active question of this audit.`);
                continue;
            }
            const row = await loadRow(ctx, item.id);
            if (!row) {
                item.active = false;
                item.outcome = "No longer in Rigorup (deleted or archived).";
                lines.push(`- Q${n}: no longer in Rigorup.`);
                continue;
            }
            restart(audit, item, row, index, item.decision?.value === "approve" && item.finding?.action === "edit" ? "Edited by hand; waiting for the check again." : "Read again; waiting for the check again.");
            lines.push(`- Q${n}: back in the audit loop.`);
        }
        await saveAudit(ctx.config.stateDir, audit);
        return [...lines, "", `Next: audit_questions with code "${audit.code}".`].join("\n");
    })));
    server.registerTool("write_report", {
        title: "Write the Excel report",
        description: "Writes the audit's Excel report (sheets Flagged Questions, Replacements, All Questions, Summary) on this computer and reads it back to check it. Needs every question solved, checked and confirmed. The reviewer approves from this report.",
        inputSchema: {
            code,
            folder: z.string().max(2000).optional().describe("Folder for the report; default Documents/Rigorup QA/<course>."),
        },
        annotations: { readOnlyHint: true },
    }, (args) => runTool(async (ctx) => withAudit(ctx, args.code, async (audit, index) => {
        const open = audit.items.filter((it) => it.active && ["blind", "check", "confirm"].includes(stageOf(it)));
        if (open.length)
            throw new UserFacingError(`${plural(open.length, "question")} of the audit ${open.length === 1 ? "is" : "are"} not finished (${open.slice(0, 15).map((it) => `Q${it.number}: ${stageOf(it) === "confirm" ? "confirm" : stageOf(it) === "check" ? "check" : "solve"}`).join(", ")}${open.length > 15 ? ", …" : ""}). Finish them first: no question may be left unchecked.`);
        const folder = args.folder?.trim() || (audit.report_path ? audit.report_path.replace(/[\\/][^\\/]*$/, "") : undefined);
        const written = await writeReport(audit, index, folder);
        audit.report_path = written.path;
        audit.report_at = new Date().toISOString();
        await saveAudit(ctx.config.stateDir, audit);
        const c = counts(audit);
        const lines = [
            `Report written and read back: ${written.path}`,
            `${plural(c.originals.length, "question")} checked; ${plural(c.flagged.length, "question")} with problems (sheet Flagged Questions, ${plural(written.rows, "row")}).`,
        ];
        if (written.cut.length)
            lines.push(`Very long cells were cut to fit Excel (${written.cut.slice(0, 5).join(", ")}).`);
        lines.push("", statusText(audit), "", "Ask the reviewer to open the report, check every row, and say which Sr numbers to approve, reject (with a reason), replace instead of correcting, or remove. Do not decide for them.");
        return lines.join("\n");
    })));
    server.registerTool("decide_findings", {
        title: "Record the reviewer's decisions",
        description: "Records what the reviewer decided on each row of the report, by Sr No. Send exactly what the reviewer said; never decide for them. Changes nothing in Rigorup.",
        inputSchema: {
            code,
            approve_all: z.boolean().default(false).describe("true only when the reviewer said to approve every row not listed otherwise."),
            approve: z.array(z.number().int().min(1)).default([]),
            reject: z.array(z.object({ sr: z.number().int().min(1), reason: z.string().min(3).max(1000) })).default([]).describe("Kept as it is; the reviewer's reason."),
            replace: z.array(z.number().int().min(1)).default([]).describe("Multiple-choice rows to replace with a new question instead of correcting."),
            remove: z.array(z.number().int().min(1)).default([]).describe("Rows to delete without a replacement."),
        },
        annotations: { readOnlyHint: true },
    }, (args) => runTool(async (ctx) => withAudit(ctx, args.code, async (audit) => {
        if (!audit.report_at || (audit.findings_at && audit.findings_at > audit.report_at))
            throw new UserFacingError(`The report does not show the latest findings: call write_report with code "${audit.code}" and let the reviewer check it first.`);
        const bySr = new Map(audit.items.filter((it) => it.sr && it.active && stageOf(it) === "flagged").map((it) => [it.sr, it]));
        const lists = [["approve", args.approve], ["replace", args.replace], ["remove", args.remove], ["reject", args.reject.map((r) => r.sr)]];
        const problems = [];
        const seen = new Map();
        for (const [name, list] of lists)
            for (const sr of list) {
                if (!bySr.has(sr))
                    problems.push(`Sr ${sr} is not a row with problems waiting in the report`);
                if (seen.has(sr))
                    problems.push(`Sr ${sr} is in both ${seen.get(sr)} and ${name}`);
                seen.set(sr, name);
            }
        for (const sr of args.replace) {
            const it = bySr.get(sr);
            if (it && !isChoice(it.kind))
                problems.push(`Sr ${sr} is not a multiple-choice question, so it cannot be replaced by the plugin (remove it, or edit it)`);
        }
        if (problems.length)
            throw new UserFacingError(`Nothing recorded:\n${problems.map((p) => `- ${p}`).join("\n")}`);
        const at = new Date().toISOString();
        let n = 0;
        const set = (it, value, note = "") => {
            it.decision = { value, note, at, round: it.round };
            it.outcome = value === "reject" ? `Rejected by the reviewer: kept as it is (${note}).` : "";
            n += 1;
        };
        for (const sr of args.approve)
            set(bySr.get(sr), "approve");
        for (const sr of args.replace)
            set(bySr.get(sr), "replace");
        for (const sr of args.remove)
            set(bySr.get(sr), "remove");
        for (const r of args.reject)
            set(bySr.get(r.sr), "reject", r.reason.trim());
        if (args.approve_all)
            for (const it of bySr.values())
                if (!it.decision)
                    set(it, "approve");
        if (!n)
            throw new UserFacingError("No decision was sent.");
        await saveAudit(ctx.config.stateDir, audit);
        const pending = [...bySr.values()].filter((it) => !it.decision).length;
        const toWrite = replaceItems(audit).length;
        return [`Recorded ${plural(n, "decision")}.${pending ? ` ${plural(pending, "row")} still waiting: ${[...bySr.values()].filter((it) => !it.decision).slice(0, 30).map((it) => it.sr).join(", ")}.` : ""}`, "", statusText(audit), ...(toWrite ? ["", `${plural(toWrite, "replacement")} to write: audit_status with code "${audit.code}" lists them with their problems.`] : [])].join("\n");
    })));
    server.registerTool("apply_fixes", {
        title: "Apply the approved corrections",
        description: "Corrects the approved 'fix' rows in Rigorup in place (same question id, so tests keep them): text, options, answer key, explanation, difficulty, topic, with tags and module set by the team's rules. Each question is read again first; one changed since the audit is checked again instead. Every fixed question goes back into the audit loop to be checked again.",
        inputSchema: { code },
        annotations: { destructiveHint: true, idempotentHint: true, openWorldHint: true },
    }, (args) => runTool(async (ctx) => withAudit(ctx, args.code, async (audit, index) => {
        await signedInOrg(ctx);
        const result = await applyFixes(ctx, audit, index);
        await saveAudit(ctx.config.stateDir, audit);
        return [`Fixed in place: ${plural(result.fixed, "question")}.`, ...(result.lines.length ? ["", ...result.lines] : []), "", "Every fixed question is checked again: run audit_questions until it is done.", "", statusText(audit)].join("\n");
    })));
    server.registerTool("draw_picture", {
        title: "Draw a picture for a replacement",
        description: 'Draws a line graph, bar chart or simple line diagram for a replacement question and uploads it to Rigorup, returning the link for image_url. layout "four": four pictures labelled Image 1 to Image 4, for options "Image 1" to "Image 4". Check the preview by eye before using the link.',
        inputSchema: {
            layout: z.enum(["single", "four"]),
            panels: z.array(panelSchema).min(1).max(4),
            upload: z.boolean().default(true).describe("false: only show the preview."),
        },
        annotations: { openWorldHint: true },
    }, (args) => runTool(async (ctx) => {
        const drawn = await drawPicture(args.layout, args.panels);
        const head = `${args.layout === "four" ? "four pictures in one, labelled Image 1 to Image 4" : "one picture"} (${drawn.width}×${drawn.height} px). Checked in code: ${drawn.checks.join(", ")}.`;
        const preview = [{ data: drawn.preview, mimeType: "image/png" }];
        if (!args.upload)
            return { text: `Preview only: ${head} Nothing uploaded.`, images: preview };
        await signedInOrg(ctx);
        const url = await ctx.api.uploadPicture(drawn.png);
        return { text: `Drew ${head}\nLink: ${url}\nUse it as image_url. Check the preview below: it shows what the question needs, the answer follows from it, every label, number and unit is readable and right.`, images: preview };
    }));
    server.registerTool("save_replacements", {
        title: "Save replacement questions",
        description: "Saves one new multiple-choice question for each approved replacement row (by Sr No), as a draft in the same course, sub-module, micro-module and difficulty, with tags set by the team's rules. Each is checked in code first (four options, one key, the explanation format, Unicode maths, no copy of any question in the course); a refused one comes back with the reasons. Saved drafts go into the audit loop to be checked like any question.",
        inputSchema: {
            code,
            questions: z
                .array(z.object({
                sr: z.number().int().min(1).describe("The Sr No of the row it replaces."),
                title: z.string().min(1).max(300),
                content: z.string().min(1).max(20000).describe("The question text (Markdown tables allowed; maths in Unicode)."),
                options: z.array(z.string().min(1).max(2000)).min(2).max(6).describe("Four option texts, A to D."),
                correct: z.string().min(1).max(20).describe('The correct letter, e.g. "B" (every correct letter for multi-select, e.g. "A, C").'),
                explanation: z.string().min(1).max(20000).describe('"Step 1: ...", ..., "Why other options are incorrect:", "Option A is incorrect because ...", ..., "Therefore, the correct answer is B. <option text>"; one item per line.'),
                syllabus_point: z.string().min(8).max(600).describe("The syllabus statement it tests, quoted with its section number."),
                image_url: z.string().max(2000).optional().describe("A link from draw_picture."),
            }))
                .min(1)
                .max(50),
        },
        annotations: { destructiveHint: false, openWorldHint: true },
    }, (args) => runTool(async (ctx) => withAudit(ctx, args.code, async (audit, index) => {
        await signedInOrg(ctx);
        const result = await saveReplacements(ctx, audit, index, args.questions);
        await saveAudit(ctx.config.stateDir, audit);
        const lines = [`Saved ${plural(result.saved.length, "replacement draft")}${result.saved.length ? `: ${result.saved.map((s) => `Sr ${s.sr} → Q${s.number} [${s.id}]`).join(", ")}` : ""}.`];
        if (result.refused.length)
            lines.push("", "Not saved (write these again):", ...result.refused.map((r) => `- Sr ${r.sr}: ${r.problems.join("; ")}`));
        lines.push("", result.saved.length ? `Next: audit_questions with code "${audit.code}" to check the new drafts like every other question.` : statusText(audit));
        return lines.join("\n");
    })));
    server.registerTool("finish_audit", {
        title: "Put the replacements in and remove the approved rows",
        description: "Only after the reviewer has looked at the replacement drafts on the Teacher dashboard and said they are right: for each checked replacement, deletes the old question, publishes the new one when the old one was published, and puts it into every test that had the old one; deletes the approved removals and takes them out of their tests. Then updates the report and says what is still open.",
        inputSchema: {
            code,
            reviewer_checked: z.literal(true).describe("true: the reviewer looked at the drafts and said to go ahead, in this chat."),
        },
        annotations: { destructiveHint: true, openWorldHint: true },
    }, (args) => runTool(async (ctx) => withAudit(ctx, args.code, async (audit, index) => {
        await signedInOrg(ctx);
        const pending = audit.items.filter((it) => it.active && it.sr && stageOf(it) === "flagged" && !it.decision);
        if (pending.length)
            throw new UserFacingError(`The reviewer has not decided Sr ${pending.slice(0, 20).map((it) => it.sr).join(", ")}${pending.length > 20 ? ", …" : ""}: decide_findings first.`);
        const result = await finishAudit(ctx, audit, index);
        const open = openWork(audit);
        if (!open.length)
            audit.finished_at = new Date().toISOString();
        await saveAudit(ctx.config.stateDir, audit);
        let report = "";
        if (audit.report_path && !audit.items.some((it) => it.active && ["blind", "check", "confirm"].includes(stageOf(it)))) {
            try {
                const written = await writeReport(audit, index, audit.report_path.replace(/[\\/][^\\/]*$/, ""));
                audit.report_path = written.path;
                audit.report_at = new Date().toISOString();
                await saveAudit(ctx.config.stateDir, audit);
                report = `Report updated: ${written.path}`;
            }
            catch {
                report = "The report could not be updated (is it open in Excel?): call write_report.";
            }
        }
        const lines = [`Replaced: ${result.replaced}. Removed: ${result.removed}.`, ...(result.lines.length ? ["", ...result.lines] : [])];
        if (report)
            lines.push("", report);
        lines.push("", open.length ? `Still open:\n${open.slice(0, 40).map((l) => `- ${l}`).join("\n")}` : "The audit is finished: every problem found was put right or decided by the reviewer.", "", "Next: check_tests on the course (without fix first).");
        return lines.join("\n");
    })));
    server.registerTool("check_tests", {
        title: "Check the course's tests",
        description: "Checks every test of a course by the team's rules: questions that no longer exist, Focused test counts and difficulty mix (10 easy / 10 medium / 10 hard / 4+6+10 mixed), questions from another sub-module, names (\"Easy - <sub-module> - Sub Module\"), times, and sub-modules without their four Focused tests. With fix true (only after the reviewer agrees), fills short Focused tests with published MCQs of the same sub-module and difficulty, takes out deleted questions, renames them and sets their time.",
        inputSchema: { course, fix: z.boolean().default(false) },
        annotations: { destructiveHint: true, openWorldHint: true },
    }, (args) => runTool(async (ctx) => {
        await signedInOrg(ctx);
        const courseId = await resolveCourse(ctx, args.course);
        const tree = await ctx.api.getCourseTree(courseId);
        const exclude = openIds(await listAudits(ctx.config.stateDir), courseId);
        const result = await checkTests(ctx, courseId, tree, args.fix, exclude);
        const lines = [`${tree.course_name}: ${plural(result.tests, "test")} checked; ${result.problemsFound} with problems${args.fix ? `; ${result.changed} changed` : ""}.`];
        if (result.lines.length)
            lines.push("", ...result.lines);
        if (result.gaps.length)
            lines.push("", "Sub-modules without all four Focused tests (make them with the Rigorup plugin's create_tests or on the dashboard):", ...result.gaps);
        if (!args.fix && result.problemsFound)
            lines.push("", "Nothing changed. Show this to the reviewer; call check_tests with fix true only if they agree.");
        if (args.fix)
            lines.push("", TEST_RULES);
        if (exclude.size)
            lines.push("", `${plural(exclude.size, "question")} with open problems in an audit on this computer ${exclude.size === 1 ? "is" : "are"} never used to fill a test.`);
        return lines.join("\n");
    }));
    // ---------------------------------------------------------------------------------------------------------
    // Questions with parts: opened and edited as in the Rigorup plugin.
    server.registerTool("get_question", {
        title: "Open a question",
        description: "Opens a saved question with all its parts, part ids, marks and mark schemes, by its id. Use before fix_question.",
        inputSchema: { question: z.string().min(1).max(2000).describe("Question id or link.") },
        annotations: { readOnlyHint: true, openWorldHint: true },
    }, (args) => runTool(async (ctx) => {
        const id = idIn(args.question);
        if (!id)
            throw new UserFacingError("Send the question id (the audit shows it in brackets).");
        await signedInOrg(ctx);
        const tree = await ctx.api.getQuestion(id);
        if (!tree)
            throw new UserFacingError("That question was not found, or this account cannot see it.");
        const lines = [`Question: ${tree.title?.trim() || "(no title)"} [${tree.id}]`, `Status: ${tree.status ?? "unknown"}. updated_at: ${tree.updated_at}`];
        if (tree.locked)
            lines.push("Locked: it is on a live assignment, so nothing about it can change until that closes.");
        else if (tree.in_use)
            lines.push("In use: students have answered it, so only text and marking can change (not marks or shape).");
        const json = JSON.stringify(without(tree, [...LOAD_FLAGS, ...NOISE]), null, 2);
        lines.push("", json.length > 60_000 ? `${json.slice(0, 60_000)}\n… (cut)` : json);
        return lines.join("\n");
    }));
    server.registerTool("fix_question", {
        title: "Edit a question's parts",
        description: "For an approved 'edit' row only (shown in the report): changes text, marks, model answers or mark schemes of a saved question in place. Call get_question first. Send if_updated_at exactly as get_question showed it. Then call recheck_questions so the audit checks it again.",
        inputSchema: {
            question: z.string().min(1).max(2000).describe("Question id."),
            if_updated_at: z.string().min(1).max(100),
            parts: z
                .array(z.object({
                id: z.string(),
                content: z.string().min(1).optional(),
                points: z.number().int().min(0).max(1000).optional(),
                own_points: z.number().int().min(0).max(1000).optional(),
                explanation: z.string().nullable().optional().describe("Model answer; null clears it."),
                marking_scheme: z.array(z.unknown()).optional(),
                rubric_extras: z.record(z.string(), z.unknown()).optional(),
            }))
                .min(1)
                .max(500),
        },
        annotations: { destructiveHint: true, openWorldHint: true },
    }, (args) => runTool(async (ctx) => {
        const id = idIn(args.question);
        if (!id)
            throw new UserFacingError("Send the question id.");
        await signedInOrg(ctx);
        const outcome = await ctx.api.editParts(id, { if_updated_at: args.if_updated_at, parts: args.parts });
        if (outcome.ok)
            return ["Saved. The question was changed in place.", ...(outcome.warnings.length ? ["", "Warnings:", ...outcome.warnings.map((w) => `- ${w}`)] : []), "", "Now call recheck_questions with its Q number so the audit checks it again."].join("\n");
        const hint = FIX_HINTS[outcome.reason ?? ""];
        throw new UserFacingError(["Not saved: " + outcome.message, ...outcome.problems.map((p) => `- ${p.path ?? "question"}: ${p.error}`), ...(hint ? ["", hint] : [])].join("\n"));
    }));
    // ---------------------------------------------------------------------------------------------------------
    server.registerPrompt("qa_course", {
        title: "QA a course's questions and tests",
        description: "Check every question already in a Rigorup course, report the errors in Excel for the reviewer, put right the approved ones (correct, replace or remove), and repair the course's tests.",
        argsSchema: {
            course: z.string().optional().describe("Course name, link or id (or say it in chat)"),
            syllabus: z.string().optional().describe("Full path of the course's official syllabus PDF"),
            sub_module: z.string().optional().describe("Only this sub-module (leave empty for the whole course)"),
            notes: z.string().optional().describe("Anything else for the AI"),
        },
    }, (args) => ({ messages: [{ role: "user", content: { type: "text", text: qaCoursePrompt(args) } }] }));
    return server;
}
