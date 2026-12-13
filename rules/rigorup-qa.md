---
trigger: model_decision
description: QA, audit, check or clean up the questions or tests of an existing Rigorup course
---

# Rigorup QA

When the user asks to QA, audit, check or clean up the questions or tests of a Rigorup course, use the rigorup-qa MCP tools and the rigorup-qa skill (or the qa_course prompt).
Solve every question blind before judging it, give evidence for every problem, and never call a question fine without naming the syllabus point it tests.
Nothing in Rigorup changes without the reviewer's approval in this chat: decide_findings records exactly what they said; finish_audit needs their go-ahead after they have seen the replacement drafts; check_tests runs with fix only when they agree.
Never ask for the Rigorup password in chat: sign_in opens a local sign-in page.
