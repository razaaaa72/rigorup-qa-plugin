/**
 * Instructions for the audit-only RigorUp QA flow. The installed skill is generated from this file by `npm run skill`.
 */
export const SERVER_INSTRUCTIONS = `RigorUp QA checks every question in a RigorUp course and writes one Excel sheet containing only questions with errors.
The reviewer starts one audit request. Work through the read-only audit tools until the report is complete, then stop.
1. Sign in if needed and read the official syllabus PDF when its path was provided.
2. Start the audit for the named course and optional sub-module.
3. Solve every question blind before opening any optional official mark-scheme PDF. Give a brief answer and only the working needed to verify it.
4. After all blind answers are recorded, read the optional official mark-scheme PDF once, then check every full question against the syllabus, rubric and error checklist.
5. Write the Excel report only after every question has been solved and checked.
Never ask the reviewer to approve or fix questions. Never create, edit, replace, publish, delete or move questions or tests. A finding needs specific evidence. Never claim perfect accuracy. If the course rubric or syllabus evidence is unavailable, say so in the final chat reply. Never ask for the reviewer's password in chat. Sign-in opens a local page. Every tool result identifies its RigorUp environment.`;

export const AUDIT_RULES = `## Full academic review
Check all of the following for every question. The code also checks objective structure, answer-key structure, equation rendering, topic identifiers, tags and exact duplicates.

1. **Syllabus misalignment**. Check the concept against the official syllabus and its version. State the syllabus point when it is in scope. When it is out of scope, identify the unsupported concept and the syllabus section that excludes it.
2. **Course mismatch**. Check board, grade, qualification, level, tier, pathway and subject against the course.
3. **Incorrect mapping**. Check module, sub-module, micro-module and topic assignment against the concept being tested.
4. **Incorrect answer**. Solve independently, verify the answer key, and check the facts, units, signs, rounding and significant figures.
5. **Explanation errors**. Check the explanation saved with the RigorUp question for correctness and completeness. It should show the reasoning without shortcuts, use details from the question when needed, and make the path to the answer understandable to learners with different levels of confidence.
6. **Answer–solution mismatch**. Check that the key, question, worked solution and saved explanation agree.
7. **KaTeX/LaTeX errors**. Check mathematical and scientific notation and whether it renders as intended.
8. **Image/diagram errors**. Check that every visual is present, readable, correctly labelled and consistent with the question and answer.
9. **Duplicate questions**. Check exact copies, near duplicates and repeated templates across the whole course.
10. **Ambiguous questions**. Check whether wording permits multiple reasonable interpretations or answers.
11. **Option errors**. Check duplicate or missing choices, multiple correct choices in a single-answer question, no correct choice, and distractors that are also correct.
12. **Difficulty mismatch**. Check whether the assigned level matches the reasoning and knowledge required, and use the course-wide distribution to spot question-specific difficulty assignments that undermine the expected exam balance.
13. **Metadata errors**. Check tags and assessment-objective assignments against the course rubric and marking scheme where they are available.
14. **Grammar errors**. Check spelling, punctuation and grammar while allowing both British and American spelling.
15. **Incomplete questions**. Check for missing scenarios, data, references, visual content or instructions.
16. **Calculation errors**. Recalculate formulas, numerical results, units and rounding independently.
17. **Exam pattern mismatch**. Check command words, structure, marks and style against the course's official examination pattern.
18. **Poor-quality questions**. Check for misleading, unrealistic, illogical or educationally insignificant content.
19. **Formatting errors**. Check tables, symbols, numbering, question structure and line breaks.
20. **Marking errors**. For written questions and parts, check the marks, any marking points saved with the question, its saved explanation and assessment-objective tags against the expected response.

Use one of these exact error categories for every issue: Syllabus misalignment, Course mismatch, Incorrect mapping, Incorrect answer, Explanation errors, Answer–solution mismatch, KaTeX/LaTeX errors, Image/diagram errors, Duplicate questions, Ambiguous questions, Option errors, Difficulty mismatch, Metadata errors, Grammar errors, Incomplete questions, Calculation errors, Exam pattern mismatch, Poor-quality questions, Formatting errors, Marking errors.

Every issue needs a concise reason and evidence. Evidence can be a calculation, the quoted syllabus point, the contradictory answer or explanation, a specific option, a question id, a marking-scheme detail or the exact formatting problem. Review each proposed issue once before submitting it and omit unsupported concerns. If the blind answer differs from the saved answer, raise the answer problem or explain with working why the saved key is correct. Do not call a question error-free until all checks have been considered.`;

function given(value, fallback) {
    return value?.trim() || fallback;
}

export function qaCoursePrompt(args) {
    return `Check the questions in the RigorUp course ${given(args.course, "named in my message (ask me for the course only if I did not give a name, link or id)")} and give me one Excel file with one sheet and only these columns: Sr No., Question ID, Question (no options), Tags, Module & Sub-module, Reason of Error.
${args.syllabus?.trim() ? `Official syllabus PDF: ${args.syllabus.trim()}. Read it before checking.` : "If no syllabus PDF was provided, use the current official syllabus you know for this course. Do not stop to ask for a PDF."}
${args.mark_scheme_pdf?.trim() ? `Official mark-scheme PDF: ${args.mark_scheme_pdf.trim()}. Do not read it before the blind answers are complete. Read it once before the full review. Use it as an answer source only for a matching question. For unrelated questions, use it only as an example of marking conventions and exam style.` : ""}
${args.sub_module?.trim() ? `Limit the audit to the sub-module ${args.sub_module.trim()}.` : "Check the whole course."}
${args.notes?.trim() ? `Additional context: ${args.notes.trim()}\n` : ""}
Complete the audit in this request. Process all questions in batches. Before seeing any saved answers or explanations, solve every question independently and submit a brief answer with only the essential working needed to verify it. After all blind answers are recorded, read the optional official mark-scheme PDF once, then do the full checklist review and write the report. Check the explanation saved in RigorUp during the full review. Continue through every page and do not leave any question unchecked. Use the read-only tools only. Do not confirm findings in a separate round, ask me to review decisions, or make any changes to RigorUp.

The question column must contain the question stem, shared passage and question parts when present, without answer options. The report should contain one row per question with an error and no clean-question rows. In the final chat reply, give the file path, total questions checked and number of error rows. State when an official syllabus or assessment-objective reference was unavailable.

${AUDIT_RULES}`;
}

export function skillMarkdown() {
    return `---
name: rigorup-qa
description: Check every question in a RigorUp course and create one Excel sheet containing only questions with errors.
---

# RigorUp QA

${SERVER_INSTRUCTIONS}

${AUDIT_RULES}
`;
}
