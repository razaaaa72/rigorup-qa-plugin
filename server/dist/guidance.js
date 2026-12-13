/**
 * What the AI is told. skills/rigorup-qa/SKILL.md is written from skillMarkdown() by `npm run skill`; a test keeps
 * them in step.
 */
export const SERVER_INSTRUCTIONS = `Rigorup QA checks the questions already in a Rigorup course, puts right the ones with errors, and repairs the course's tests, with the reviewer's approval at every change.
The job, in order (prompt qa_course):
1. whoami (sign_in if needed). Read the course's official syllabus PDF with read_pdf if the reviewer gave one.
2. start_audit with the course (and the syllabus PDF path). It loads every question of the course and runs the checks made in code.
3. The audit loop, until audit_questions says it is finished: audit_questions shows questions without their answer keys -> solve each and send submit_answers -> it shows them with everything -> judge each and send submit_checks. Then confirm_flags / submit_confirmations: every problem you raised is shown again; keep it or withdraw it with a reason.
4. write_report: an Excel file of every question with a problem. The reviewer checks it and tells you what to approve; send that with decide_findings.
5. apply_fixes corrects the approved "fix" questions in place; save_replacements saves a new question for each approved "replace" question (as drafts). Both come back into the audit loop and are checked again like any other question.
   An approved "edit" (a question with parts, or a mark scheme) is made with get_question and fix_question, then recheck_questions puts it back into the loop.
6. When the reviewer has looked at the replacement drafts on the Teacher dashboard and says so, finish_audit publishes them, deletes the old questions (and the approved "remove" ones) and puts the replacements into the old questions' tests.
7. check_tests with the course: every test's question count, difficulty mix and name by the team's rules; with fix true (after the reviewer agrees) it fills and renames.
Rules that never bend:
- Solve every question yourself in the blind step, from only what is shown. Never guess, never answer from the key.
- A problem needs evidence: your working, the syllabus section, the exact wrong text, the duplicate's id. A question is fine only when you can name the syllabus point it tests.
- Nothing in Rigorup changes without the reviewer's approval in this chat (decide_findings, finish_audit with reviewer_checked, check_tests with fix). Never approve for them.
- A long audit continues in a new chat: audit_status lists the audits on this computer and says where each one stands.
Never ask the reviewer for their password in chat: sign_in opens a local sign-in page. Every result starts with the Rigorup environment (test or production); mention it when you report back.`;
/** The checklist for the full check: the team's QA master prompt, condensed. */
export const AUDIT_RULES = `## The full check (submit_checks)
For every question, judge each of these. The code has already checked structure, maths rendering (KaTeX, as the dashboard renders it), tags, topic ids and exact duplicates ("Found in code"); you judge everything it cannot.
1. Syllabus. Name the concept the question tests and compare it with the course's official syllabus: its board, qualification, level, tier and code (from the course name, and the syllabus PDF when you have it). "in" needs syllabus_point: the syllabus statement it tests, quoted with its section number. "out" needs an issue of category Out of Syllabus (or Wrong Board / Curriculum, Wrong Qualification / Grade / Academic Level, Wrong Tier / Pathway, Wrong Subject) naming the exact concept, term, formula or method beyond the syllabus, and the section it is missing from. Not out of syllabus: a topic many boards share; unfamiliar wording or context; a hard question; a concept the question itself explains; a prerequisite the syllabus builds on.
2. Answer. Your blind answer is compared with the key. If they differ (or you answered unclear), work it again carefully: either raise Incorrect Answer / Ambiguous / Incomplete Question with your working, or explain in key_note, with working, why the key is right. Also check: exactly one correct option (every correct one for multi-select), no distractor that is also right, the correct answer among the options, units, signs, rounding, significant figures.
3. Explanation. It must be correct, reach the key, and not use wrong reasoning even when it ends at the right answer. Style is not an error.
4. Clarity and completeness. Missing data, undefined terms, two readings that give different answers, a picture or table it needs but does not have (Missing Content).
5. Language. Real spelling and grammar errors only; British and American spelling are both right.
6. Formatting the code cannot see: a wrong symbol, unit or chemical formula; formatting that changes the meaning.
7. Topic. The sub-module (and micro-module) must be the one the question mainly tests. Raise it only for a clear mismatch, and give the right sub_module_id from the topic list.
8. Difficulty. easy: one step, recall or direct use; medium: two or three steps, application; hard: three or more steps of reasoning. Raise it only for a clear mismatch.
9. Duplicates. For a "possible duplicate" hint, decide whether both test the same thing in the same way (then Duplicate Question on the newer one).
10. Pictures. The picture must match the question and the key: labels, scales, values.
Severity: critical (wrong board or syllabus, wrong answer key, unanswerable), major (wrong explanation, two right options, wrong topic, broken maths, duplicate), minor (spelling, cosmetic formatting, small explanation slip).
Action, one per question with problems:
- "fix": put it right in place (same question id, so its tests keep it). Give the corrected fields in correction: title, content, options (all four texts, A–D in saved order), correct (saved letters, e.g. "C"), explanation, difficulty, sub_module_id, micro_module_id. The plugin works out tags and module itself. Use fix for a wrong key, explanation, wording, maths, difficulty or topic.
- "replace": a new question on the same syllabus point is written later. Required for out of syllabus, wrong board, level, tier or subject, a duplicate, or a structure the code says cannot be fixed.
- "remove": delete without a replacement. Only for a question copied from a past paper (tagged with the paper's month, year, paper number and code) that the current syllabus no longer covers, or a redundant copy the reviewer does not want replaced.
- For a question with parts or a written answer: "edit" (give the exact change in each issue's correction_text) or "remove".
Never raise a problem you cannot show. Never call a question fine because it looks fine: solve it.`;
export const CONFIRM_RULES = `## Confirm (confirm_flags, submit_confirmations)
Every question you raised a problem on comes back on its own. Check each problem again from scratch, as if someone else had raised it: solve the question again, reread the syllabus section, compare the duplicate. Keep the ones you can still show (keep: [issue numbers]) and withdraw the rest with the reason they are not errors (drop: [{index, reason}]). You may send a better action or correction. The code's own findings stay.`;
export const REPLACEMENT_RULES = `## Replacement questions (save_replacements)
One new question for each approved "replace" question, sent with its report number (sr).
- The plugin keeps the old question's course, sub-module, micro-module and difficulty, and sets the tags by the team's rules (its sub-module's tags, "table"/"tablebasedquestion" for a Markdown table, "image"/"imagebasedquestion" for a picture, and the old question's other tags such as paper details). If the report fixed the topic or the difficulty, the corrected one is used.
- Test the same syllabus point as the old question, at the same difficulty, in a new way. It must not have any of the old question's problems, and must not repeat any question in the course (the plugin refuses exact and near copies).
- Solve first: write the stem, solve it completely, check every number, unit, sign and rounding, write the explanation, then four options with realistic student errors as distractors. Exactly one correct option. No "All of the above" or "None of the above", no overlapping ranges.
- Explanation, one string with a line per item: "Step 1: ..." (easy 1 step, medium 2–3, hard 3 or more); then "Why other options are incorrect:" and one line per wrong option in letter order, "Option A is incorrect because ..."; last line "Therefore, the correct answer is B. <exact option text>".
- Maths in Unicode only: x², x³, √, ×, ÷, π, ≤, ≥, ≠, ½, ⅓, °, subscripts like H₂O and CO₂; never LaTeX, \\( \\), $$ or a dollar sign (money as "USD 5"). Tables as Markdown (header row, | --- | row, blank line before and after). The plugin refuses LaTeX and dollar signs.
- A picture question needs a picture from draw_picture (image_url). Never mention a source document, the QA or "Critical Thinking" in a question.
- syllabus_point: the statement the question tests, quoted with its section number.
Each replacement is saved as a draft and comes back into the audit loop (audit_questions) to be solved blind and checked like every other question. A replacement with a problem is written again with save_replacements (the plugin deletes the failed draft).`;
export const TEST_RULES = `## Tests (finish_audit, check_tests)
- finish_audit puts each replacement into every test that had the old question (same place, same topic) and takes a removed question out of its tests.
- check_tests checks every test of the course. A Focused test is one sub-module's: "Easy - <sub-module> - Sub Module" (10 easy), "Medium - ..." (10 medium), "Hard - ..." (10 hard), "Mixed - ..." (4 easy, 6 medium, 10 hard). It reports questions that no longer exist, counts that are short or over, questions from another sub-module, names that break the format, and sub-modules without their four Focused tests. With fix true it fills short Focused tests with published MCQs of the same sub-module and difficulty and renames them; every other problem is listed for a person.
- Run check_tests without fix first, show the reviewer what it found, and run it with fix true only when they agree.`;
function given(value, fallback) {
    return value?.trim() || fallback;
}
export function qaCoursePrompt(args) {
    return `Run the Rigorup QA on the course ${given(args.course, "named in my message (its name, link or id; if I haven't given one, ask me for it before doing anything else)")}.
${args.syllabus?.trim() ? `Syllabus PDF: ${args.syllabus.trim()}. Read it first with read_pdf (its subject content is the scope).` : "If I gave the course's official syllabus or specification PDF, read it first with read_pdf. If I did not, ask me for it once; if I have none, use your knowledge of the course's current official syllabus and say so in your report."}
${args.sub_module?.trim() ? `Only the sub-module: ${args.sub_module.trim()}.` : "All of the course's questions."}
${args.notes?.trim() ? `Notes: ${args.notes.trim()}\n` : ""}
Steps:
1. whoami (sign_in if needed). Read the syllabus PDF. If its code is not the course's code, stop and ask me.
2. start_audit. If an audit of this course is already on this computer (audit_status), continue that one instead of starting again.
3. Loop audit_questions -> submit_answers -> submit_checks until it says the checks are done; then confirm_flags -> submit_confirmations until nothing is left. Do not stop part-way to ask me; if the chat gets long, tell me the audit code so I can continue it in a new chat.
4. write_report, and tell me where the Excel file is, how many questions were checked and how many have problems by category. Ask me to check the report and say which rows to approve, reject, or replace instead of correct.
5. Only after my answer: decide_findings with exactly what I said. Then apply_fixes, then save_replacements for every approved replacement, then the audit loop again for the fixed and new questions, then write_report again.
6. Ask me to look at the replacement drafts on the Teacher dashboard (Question database, filter Draft). Only when I say they are fine: finish_audit with reviewer_checked true.
7. check_tests without fix; show me what it found; with fix true only if I agree.
8. Report: the audit code, the Excel path, counts checked / fixed / replaced / removed / rejected, what could not be done and why, and the tests changed.

${AUDIT_RULES}

${CONFIRM_RULES}

${REPLACEMENT_RULES}

${TEST_RULES}`;
}
export function skillMarkdown() {
    return `---
name: rigorup-qa
description: Check every question already in a Rigorup course for errors (syllabus, answer key, explanation, wording, maths, tags, topic, difficulty, duplicates), report them in Excel for the reviewer to approve, fix or replace the approved ones, and repair the course's tests, with the rigorup-qa MCP tools. Use when the reviewer asks to QA, audit, check or clean up the questions or tests of a Rigorup course.
---

# Rigorup QA

${SERVER_INSTRUCTIONS}

${AUDIT_RULES}

${CONFIRM_RULES}

${REPLACEMENT_RULES}

${TEST_RULES}
`;
}
