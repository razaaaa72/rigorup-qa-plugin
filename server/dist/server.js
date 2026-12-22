import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { envLine } from "./config.js";
import { SignedOutError, UserFacingError } from "./errors.js";
import { AUDIT_RULES, qaCoursePrompt, SERVER_INSTRUCTIONS } from "./guidance.js";
import { MAX_PAGES_TEXT_ONLY, MAX_PAGES_WITH_IMAGES, normalisePdfPath, readPdf } from "./pdf/reader.js";
import { blindSheet, fullSheet, PAGE, recordBlind, settle, stageOf, validateCheck } from "./qa/audit.js";
import { CATEGORIES, courseIndex } from "./qa/checks.js";
import { counts, writeReport } from "./qa/report.js";
import { loadRows, newAudit, pictures } from "./qa/service.js";
import { listAudits, loadAudit, newCode, saveAudit } from "./qa/state.js";
export const VERSION = "2.0.0";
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
/** Counts and the next read-only audit action. */
function statusText(audit) {
    const c = counts(audit);
    const pending = (c.stages.blind ?? 0) + (c.stages.check ?? 0);
    const checked = (c.stages.clean ?? 0) + (c.stages.flagged ?? 0);
    const lines = [
        `Audit ${audit.code}: ${audit.course_name}${audit.sub_module_title ? `, sub-module ${audit.sub_module_title}` : ""}. Started ${audit.created_at.slice(0, 16).replace("T", " ")} UTC.`,
        `${plural(checked, "question")} checked of ${c.originals.length}; ${plural(c.stages.flagged ?? 0, "question")} with errors; ${plural(pending, "question")} still to check.`,
    ];
    if (audit.report_path)
        lines.push(`Report: ${audit.report_path}`);
    if (pending)
        lines.push(`Continue with audit_questions using code "${audit.code}".`);
    else if (!audit.report_path)
        lines.push(`The audit is ready for write_report using code "${audit.code}".`);
    else
        lines.push("The audit and Excel export are complete.");
    return lines.join("\n");
}
function courseRubricText(audit) {
    const sections = audit.course_rubric?.sections;
    if (!sections)
        return "Course assessment-objective and marking rubric reference is unavailable.";
    const names = {
        "assessment-objectives": "Assessment objectives",
        "command-words": "Command words",
        "general-rules": "General marking rules",
        "level-tables": "Level marking tables",
    };
    const lines = [];
    for (const key of Object.keys(names)) {
        const items = sections[key]?.items;
        if (!Array.isArray(items) || !items.length)
            continue;
        const details = items.map((item) => {
            if (!item || typeof item !== "object")
                return String(item);
            const lead = item.code ?? item.word ?? item.key;
            const body = [item.name, item.description, item.definition, item.approach, item.rule]
                .filter((value) => typeof value === "string" && value.trim())
                .join(". ");
            if (key === "level-tables")
                return JSON.stringify(item);
            return [lead, body].filter(Boolean).join(": ") || JSON.stringify(item);
        });
        lines.push(`${names[key]}: ${details.join(" | ")}`);
    }
    const board = sections.settings?.board;
    if (board?.value)
        lines.push(`Course board: ${board.value} (${board.source ?? "source not recorded"})`);
    return lines.length ? `Course marking rubric reference\n${lines.join("\n")}` : "The course has no saved assessment-objective or marking-rubric items.";
}
function courseDifficultyText(audit) {
    const counts = { easy: 0, medium: 0, hard: 0, unassigned: 0 };
    for (const item of audit.items) {
        if (item.role !== "original")
            continue;
        const level = String(item.row.difficulty ?? "").toLowerCase();
        counts[["easy", "medium", "hard"].includes(level) ? level : "unassigned"] += 1;
    }
    return `Course-wide difficulty distribution: ${counts.easy} easy, ${counts.medium} medium, ${counts.hard} hard, ${counts.unassigned} unassigned. Compare balance with the official exam pattern when available, and report only question-specific difficulty errors.`;
}
const issueSchema = z.object({
    category: z.string().max(80).describe(`Allowed categories are ${CATEGORIES.join(", ")}.`),
    severity: z.enum(["critical", "major", "minor"]),
    issue: z.string().max(3000).describe("Exactly what is wrong."),
    evidence: z.string().max(3000).describe("Your working, the syllabus section, the exact wrong text, or the duplicate's id."),
});
const code = z.string().min(1).max(40).describe('The audit code, e.g. "qa-1a2b3c".');
const course = z.string().min(1).max(2000).describe("Course name (as on the Teacher dashboard), link or id.");
const MAX_PAGE_CHARS = 30_000;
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
        description: "Lists the course's modules, sub-modules and micro-modules with their ids so the audit can check question mapping.",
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
        description: "Loads every question of a course (or of one sub-module) that is not archived, checks each in code (structure, answer key, KaTeX rendering, tags, topic, exact duplicates), and gives an audit code. Then complete the blind-answer pass before any full review. Read the syllabus PDF first and any optional official mark-scheme PDF only after all blind answers are submitted. Changes nothing in Rigorup.",
        inputSchema: {
            course,
            syllabus_pdf: z.string().max(2000).optional().describe("Full path of the course's official syllabus PDF."),
            mark_scheme_pdf: z.string().max(2000).optional().describe("Optional full path of an official paper mark-scheme PDF. Read it only after all questions have blind answers. Use it as an answer source only for a matching question."),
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
        let markScheme = null;
        if (args.mark_scheme_pdf?.trim()) {
            try {
                markScheme = normalisePdfPath(args.mark_scheme_pdf);
            }
            catch (error) {
                throw new UserFacingError(`The official mark-scheme PDF path is not usable: ${error instanceof Error ? error.message : "check it"}.`);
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
        const hasWritten = rows.some((row) => row.has_parts || ["open_ended", "drawing"].includes(row.question_type));
        const courseRubric = hasWritten ? await ctx.api.getCourseRubric(courseId) : null;
        const audit = newAudit({ code: newCode(), courseTree: tree, rows, subModule: sub, syllabusPdf: syllabus, markSchemePdf: markScheme, courseRubric, env: ctx.config.env, apiHost: apiHost(ctx.config), who: profile.email ?? profile.userId });
        await saveAudit(ctx.config.stateDir, audit);
        const kinds = {};
        for (const it of audit.items)
            kinds[it.kind] = (kinds[it.kind] ?? 0) + 1;
        const found = audit.items.filter((it) => it.auto.length).length;
        return [
            `Audit ${audit.code} started: ${tree.course_name}${sub ? `, sub-module ${sub.title}` : ""}.`,
            `${plural(audit.items.length, "question")}: ${kinds.mcq ?? 0} multiple choice, ${kinds.multi ?? 0} multi-select, ${kinds.written ?? 0} written, ${kinds.tree ?? 0} with parts.`,
            `Initial code checks identified possible issues in ${found} question${found === 1 ? "" : "s"}. Every question still receives a blind solve and full review.`,
            syllabus ? `Syllabus PDF: ${syllabus}. Read it with read_pdf now if you have not.` : "No syllabus PDF: judge the syllabus against the course's current official syllabus (board, qualification, tier and version), then state in the final reply that no PDF was provided.",
            markScheme ? `Official mark-scheme PDF: ${markScheme}. Read it after the blind answers are complete, once before the full review. Use it as an answer source only for matching questions.` : null,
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
            return statusText(audit);
        });
    }));
    server.registerTool("audit_questions", {
        title: "Next questions of the audit",
        description: `Shows the next questions of the audit (up to ${PAGE}). It completes the blind-answer pass for every question before showing any answer keys or explanations. Blind questions have options in a new order under new letters. Once all are answered, full questions are shown for review.`,
        inputSchema: { code },
        annotations: { readOnlyHint: true, openWorldHint: true },
    }, (args) => runTool(async (ctx) => withAudit(ctx, args.code, async (audit, index) => {
        await signedInOrg(ctx);
        const course = `Course: ${audit.course_name}. Syllabus: ${audit.syllabus_pdf ? `${audit.syllabus_pdf} (read it with read_pdf if you have not in this chat)` : "the course's current official syllabus"}.\n${courseDifficultyText(audit)}`;
        const checking = audit.items.filter((it) => it.active && stageOf(it) === "check");
        const blind = audit.items.filter((it) => it.active && stageOf(it) === "blind");
        const images = [];
        if (!blind.length && checking.length) {
            const page = [];
            let size = 0;
            for (const item of checking) {
                if (page.length >= PAGE)
                    break;
                const imageStart = images.length;
                const text = fullSheet(item, index, await pictures(ctx, item, images));
                if (page.length && size + text.length > MAX_PAGE_CHARS) {
                    images.splice(imageStart);
                    break;
                }
                page.push(text);
                size += text.length;
            }
            const text = [
                `Audit ${audit.code}: ${page.length} answered question${page.length === 1 ? "" : "s"} to check in full (${checking.length} waiting).`,
                course,
                audit.mark_scheme_pdf ? `Official mark-scheme PDF: ${audit.mark_scheme_pdf}. Read it once with read_pdf before this full review if you have not already. Use it as an answer source only for a matching question; for unrelated questions, use it only as an example of marking conventions and exam style.` : null,
                courseRubricText(audit),
                `Check each by the rules below and send submit_checks with code "${audit.code}" and one check per question.`,
                "",
                page.join("\n\n"),
                "",
                AUDIT_RULES,
            ].join("\n");
            return images.length ? { text: `${text}\n\nThe pictures follow in order.`, images } : text;
        }
        if (!blind.length) {
            return `Every question is solved and checked. ${statusText(audit)}`;
        }
        const page = [];
        let size = 0;
        for (const item of blind) {
            if (page.length >= PAGE)
                break;
            const imageStart = images.length;
            const text = blindSheet(item, await pictures(ctx, item, images));
            if (page.length && size + text.length > MAX_PAGE_CHARS) {
                images.splice(imageStart);
                break;
            }
            item.shown_round = item.round;
            page.push(text);
            size += text.length;
        }
        await saveAudit(ctx.config.stateDir, audit);
        const done = audit.items.filter((it) => ["clean", "flagged", "inactive"].includes(stageOf(it))).length;
        const text = [
            `Audit ${audit.code}: ${page.length} question${page.length === 1 ? "" : "s"} to solve (${blind.length} left; ${done} of ${audit.items.length} done). Answer keys and explanations are hidden; the options are in a new order under new letters.`,
            course,
            audit.mark_scheme_pdf ? `Official mark-scheme PDF: ${audit.mark_scheme_pdf}. Do not read it or use its answers until every question has a blind answer.` : null,
            "Solve each independently from only what is shown. Submit a brief answer and only the essential working needed to verify it. Do not write a full explanation here. The explanation saved in Rigorup will be checked during the full review.",
            `Then call submit_answers with code "${audit.code}" and one answer per question: {"number": 12, "choice": "Q"} (every correct letter for multi-select, e.g. "P, S"); {"number": 13, "answer": "..."} for a written answer or a question with parts (briefly, each part); or "choice": "unclear" with a note saying why (a picture is unreadable, no option fits, two fit).`,
            "",
            page.join("\n\n"),
        ].join("\n");
        return images.length ? { text: `${text}\n\nThe pictures follow in order.`, images } : text;
    })));
    server.registerTool("submit_answers", {
        title: "Send your blind answers",
        description: "Records concise independent answers. Once every question has a blind answer, the full review phase begins and reveals saved answers and explanations.",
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
    }, (args) => runTool(async (ctx) => withAudit(ctx, args.code, async (audit) => {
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
        const lines = [`Recorded ${plural(recorded.length, "answer")}.`];
        if (problems.length)
            lines.push("Not recorded:", ...problems.map((p) => `- ${p}`));
        if (recorded.length) {
            const blindLeft = audit.items.filter((item) => item.active && stageOf(item) === "blind").length;
            if (blindLeft) {
                lines.push("", `${plural(blindLeft, "question")} ${blindLeft === 1 ? "remains" : "remain"} for a blind answer. Continue with audit_questions. Saved answers and explanations stay hidden until the blind pass is complete.`);
            }
            else {
                lines.push("", "All blind answers are recorded.");
                if (audit.mark_scheme_pdf)
                    lines.push(`Read the official mark-scheme PDF now with read_pdf: ${audit.mark_scheme_pdf}. Use it as an answer source only for a matching question.`);
                lines.push(`Next: audit_questions with code "${audit.code}" for the full review.`);
            }
        }
        return lines.join("\n");
    })));
    server.registerTool("submit_checks", {
        title: "Send your full checks",
        description: "Records your full check of each answered question, including the syllabus point and evidence for every error. No question or test is changed.",
        inputSchema: {
            code,
            checks: z
                .array(z.object({
                number: z.number().int().min(1),
                syllabus: z.enum(["in", "out"]),
                syllabus_point: z.string().max(600).optional().describe('Required for "in": the syllabus statement it tests, quoted with its section number.'),
                issues: z.array(issueSchema).max(12).default([]),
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
        lines.push("", left ? `Next: audit_questions with code "${audit.code}" (${plural(left, "question")} left).` : `Every question is solved and checked. Next: write_report with code "${audit.code}".`);
        return lines.join("\n");
    })));
    server.registerTool("write_report", {
        title: "Write the Excel report",
        description: "Writes one Excel sheet listing only questions with errors, using the six requested columns, and reads it back to verify the file. Refuses to export until every question has completed the blind-answer and full-review checks.",
        inputSchema: {
            code,
            folder: z.string().max(2000).optional().describe("Folder for the report; default Documents/Rigorup QA/<course>."),
        },
        annotations: { readOnlyHint: true },
    }, (args) => runTool(async (ctx) => withAudit(ctx, args.code, async (audit, index) => {
        const open = audit.items.filter((it) => it.active && ["blind", "check"].includes(stageOf(it)));
        if (open.length)
            throw new UserFacingError(`${plural(open.length, "question")} of the audit ${open.length === 1 ? "is" : "are"} not finished (${open.slice(0, 15).map((it) => `Q${it.number}: ${stageOf(it) === "check" ? "full review" : "blind answer"}`).join(", ")}${open.length > 15 ? ", …" : ""}). Continue the audit first so no question is skipped.`);
        const folder = args.folder?.trim() || (audit.report_path ? audit.report_path.replace(/[\\/][^\\/]*$/, "") : undefined);
        const written = await writeReport(audit, index, folder);
        audit.report_path = written.path;
        audit.report_at = new Date().toISOString();
        audit.finished_at = audit.report_at;
        await saveAudit(ctx.config.stateDir, audit);
        const c = counts(audit);
        const lines = [
            `Report written and read back: ${written.path}`,
            `${plural(c.originals.length, "question")} checked; ${plural(c.flagged.length, "question")} with errors (${plural(written.rows, "row")} in the Error Questions sheet).`,
        ];
        if (written.cut.length)
            lines.push(`Very long cells were cut to fit Excel (${written.cut.slice(0, 5).join(", ")}).`);
        lines.push("", "This audit is read-only. No question, test, or other Rigorup data was changed.");
        return lines.join("\n");
    })));
    // ---------------------------------------------------------------------------------------------------------
    server.registerPrompt("qa_course", {
        title: "Check a course's questions",
        description: "Check every question in a Rigorup course and create one Excel sheet containing only the questions with errors.",
        argsSchema: {
            course: z.string().optional().describe("Course name, link or id (or say it in chat)"),
            syllabus: z.string().optional().describe("Full path of the course's official syllabus PDF"),
            mark_scheme_pdf: z.string().optional().describe("Optional full path of an official paper mark-scheme PDF. Read after the blind answers are complete."),
            sub_module: z.string().optional().describe("Only this sub-module (leave empty for the whole course)"),
            notes: z.string().optional().describe("Anything else for the AI"),
        },
    }, (args) => ({ messages: [{ role: "user", content: { type: "text", text: qaCoursePrompt(args) } }] }));
    return server;
}
