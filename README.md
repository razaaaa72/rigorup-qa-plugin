# Rigorup QA plugin for Antigravity

Checks the questions **already in a Rigorup course** for errors, writes an Excel report for the
reviewer, fixes, replaces or removes the questions the reviewer approves, and repairs the course's
tests. Works on Windows and Mac.

It replaces the old ChatGPT QA process (download question PDFs, have ChatGPT build an error sheet,
delete questions by hand, generate replacement JSON, double-check it, upload it, then fix test
counts and names). The plugin reads the questions from Rigorup directly. It makes the error sheet,
the corrections and the replacements, and it checks each step in code. Nothing in Rigorup changes
until the reviewer approves.

This is a separate plugin from the Rigorup question plugin (`rigorup-plugin-tags`). It is called
`rigorup-qa`, so you can install both side by side. Both use the same Rigorup sign-in.

This build talks to the **Rigorup production** environment. Every tool reply starts with the
environment name.

## Install (once)

You need:

- **Git**: https://git-scm.com/downloads
- **Node.js 22.13 or newer** (the LTS version is fine): https://nodejs.org
- **Antigravity**, with the `agy` command available in a terminal

Then:

1. **Close Antigravity completely.**
2. Open a terminal (PowerShell on Windows, Terminal on Mac). Go to the folder where you keep
   plugins (for example Documents) and run:

   ```sh
   git clone https://github.com/razaaaa72/rigorup-qa-plugin.git rigorup-qa-plugin
   ```
3. Install it:
   - **Windows:** open the `rigorup-qa-plugin` folder and double-click **update.cmd**.
   - **Mac:** run `./rigorup-qa-plugin/update.sh`
4. Open Antigravity and say **"sign in to Rigorup"**. A sign-in page opens in your browser. Type
   your Rigorup email and password there, never in the chat. If you are already signed in to the
   Rigorup question plugin, you are signed in here too.

Keep the `rigorup-qa-plugin` folder: updates run from it.

## Update

When a new version is out, the plugin says so in Antigravity: in the first reply of a session,
and whenever you ask "who am I signed in as". Close Antigravity completely, run **update.cmd**
(Windows) or `./rigorup-qa-plugin/update.sh` (Mac) again, and reopen Antigravity. You stay signed in.

## Use

Pick the **qa_course** prompt in Antigravity, or just ask:

- *QA the course IGCSE Physics (0625) with the syllabus C:\Specs\0625_syllabus.pdf*
- *QA only the sub-module Speed and Velocity of IGCSE Physics (0625)*
- *Continue the QA audit qa-1a2b3c* (in a new chat, after a long audit)

### What happens

1. **Audit.** `start_audit` loads every question of the course that is not archived: drafts and
   published ones, with and without parts. It checks each one in code first:
   - option count, empty or repeated options, the answer key;
   - maths, which is rendered with KaTeX exactly as the Teacher dashboard renders it;
   - literal `\n`, broken tables, missing explanations and difficulty;
   - the sub-module, micro-module and module ids, and the team's tags;
   - exact copies of another question.
2. **Solve blind.** The AI sees each question as a student does: no answer key, no explanation,
   and the options shuffled under new letters (P, Q, R, S). It solves every question, and the code
   compares its answer with the saved key. A wrong key cannot slip through, because the AI never
   sees the key before it answers.
3. **Full check.** The AI then sees everything and judges the syllabus and the team's 18 error
   categories. "In syllabus" needs the syllabus point quoted. Every problem needs evidence. Every
   correction is applied in code and must clear every code finding before it is accepted.
4. **Confirm.** Every problem the AI raised is shown to it again, on its own. It keeps the problem
   or withdraws it with a reason. Problems found in code cannot be withdrawn.
5. **Report.** `write_report` writes the Excel file (by default to Documents/Rigorup QA/<course>/)
   and reads it back to check it. It has four sheets:
   - **Flagged Questions**: Sr No, Q No, Question ID, Full Question, Tags, Module, Difficulty,
     Status, Reason of Error, Severity, Recommended Action, Decision, Outcome.
   - **Replacements**: the new questions, with explanation, tags, syllabus point and check result.
   - **All Questions**: every question checked, with its blind result and syllabus point, so you
     can see nothing was skipped.
   - **Summary**: counts by category, severity and action.
6. **Reviewer decides.** Check the report and tell the AI which Sr numbers to **approve**, which to
   **reject** (with your reason), which to **replace** instead of correcting, and which to
   **remove**. "Approve all" approves every row you did not mention.
7. **Put right.**
   - `apply_fixes` corrects the approved rows in place, so the question id stays the same and its
     tests keep it. The plugin sets the tags and module itself.
   - `save_replacements` writes a new question for each approved replacement: same course,
     sub-module, micro-module and difficulty, with the team's tags, saved as a draft. Every
     corrected or new question goes through steps 2–4 again.
   - Questions with parts are edited with `fix_question`, then checked again.
8. **Finish.** Look at the replacement drafts on the Teacher dashboard (Question database, filter
   Draft) and tell the AI they are fine. `finish_audit` then:
   - deletes each old question;
   - publishes its replacement if the old one was published;
   - puts the replacement into every test that had the old one;
   - deletes the approved removals and takes them out of their tests.
   The report is updated with the outcome of every row.
9. **Tests.** `check_tests` checks every test of the course and changes nothing until you agree:
   - questions that no longer exist;
   - Focused test counts (10 easy, 10 medium, 10 hard, mixed 4 + 6 + 10) and times (5, 10, 20 and
     35 minutes);
   - questions from another sub-module;
   - names, in the format `Easy - <Sub-module> - Sub Module`;
   - sub-modules without their four Focused tests.

   With your agreement (`fix` true) it fills short Focused tests with published MCQs of the same
   sub-module and difficulty, renames them and sets their times.

An audit is kept on this computer, so a long one can continue in a new chat (`audit_status`).

### Safety

- Nothing in Rigorup changes before the reviewer's decision: `start_audit`, the audit loop,
  `write_report` and `decide_findings` only read.
- Every change is made only if nobody saved the question or test since the plugin read it. A
  question changed in the meantime is checked again instead of being overwritten.
- A question is deleted only after its replacement has passed every check, the reviewer has seen
  the draft, and `finish_audit` was called with the reviewer's go-ahead.
- Rigorup itself decides who may change or delete a question. Only the account that made it, a
  manager or an admin may change it, and only the account that made it or an admin may delete it.
  A question on a live assignment cannot change until the assignment closes. The report says when
  Rigorup refused.

### Limits

- The AI's judgement (syllabus, wording, difficulty, near duplicates) is a recommendation. That is
  why every row needs the reviewer's decision.
- Replacements are written for multiple-choice questions only. A question with parts or a written
  answer is edited or removed.
- A question that uses a shared reading passage is replaced on the dashboard, not by the plugin.

## Tags

The plugin sets tags by the academic team's rules:

| Question | Tags |
|---|---|
| Written from a topic PDF, or a replacement | the sub-module name in lowercase, and without spaces if it has several words (`air pollution`, `airpollution`); `table` and `tablebasedquestion` for a table question; `image` and `imagebasedquestion` for a picture question; then its other tags, such as a past paper's details |
| Copied from a past paper | the paper's details only: month, year, paper number, code (`May/June`, `2025`, `Paper 2`, `0610/22`), and `openendedquestion` for a written paper |

## For developers

All code is the compiled JavaScript in `server/dist`, with its dependencies in `server/node_modules`
(committed, with the native binaries for Windows and both kinds of Mac). Do not run `npm install`:
it can remove the binaries for other platforms.

```sh
node --test server/test/                       # offline tests against a fake Rigorup
(cd server && npm run skill)                   # rewrite skills/rigorup-qa/SKILL.md from server/dist/guidance.js
```

A release is a version bump in `plugin.json` and `server/dist/server.js`, a commit, and a tag
`vX.Y.Z` on `main`. Installed copies check the tags and offer the update.
