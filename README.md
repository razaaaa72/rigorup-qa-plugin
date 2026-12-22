# Rigorup QA

Rigorup QA checks the questions already stored in a Rigorup course and writes one Excel workbook with one sheet containing only questions that have errors. It does not edit questions, tests or other Rigorup data.

The `qa_course` prompt runs the audit from one request. The plugin first collects a brief independent answer for every question without showing saved answers or explanations. It then checks the full questions against the course context and error checklist. The optional official mark-scheme PDF is read after the blind-answer pass. The user does not need to approve findings or run a repair workflow.

## What the Excel file contains

The workbook has one sheet named `Error Questions` and exactly these columns:

1. Sr No.
2. Question ID
3. Question (no options)
4. Tags
5. Module & Sub-module
6. Reason of Error

There is one row per question with one or more findings. Clean questions are omitted. A question with parts includes its part text, and shared passage text is included where available.

## Checks

The review covers syllabus misalignment, course mismatch, incorrect mapping, incorrect answers, explanation errors, answer–solution mismatch, KaTeX/LaTeX errors, image and diagram errors, duplicates, ambiguity, option errors, difficulty mismatch, metadata errors, grammar, incomplete questions, calculation errors, exam-pattern mismatch, poor-quality questions, formatting, and marking errors.

The code checks question structure, answer-key structure, equation rendering, tags, topic identifiers and exact duplicates. During the full review, the agent sees the explanation saved with each Rigorup question and any marking points stored with it. For written questions and questions with parts, it also reads the course's saved assessment-objective and marking references when available. A course-wide difficulty count is included in each review batch so question-specific difficulty errors can be judged against the course pattern.

## Accuracy and limitations

The audit is designed to catch errors quickly, but no AI review can guarantee 100% accuracy. Syllabus and exam-pattern checks are stronger when you provide the official syllabus PDF. If no PDF is provided, the audit uses the current syllabus knowledge available to the model and says in the final reply that no PDF was supplied. You can also provide an official paper mark-scheme PDF. It is read after every question has a blind answer and is treated as an answer source only for a matching question. A saved course assessment rubric may also be unavailable. Course mismatch checks use the course title and available rubric board, since Rigorup's course-tree data does not expose every qualification and tier field. Image quality, unusual question structures, provider limits and model judgement can affect results.

The report is a read-only audit result. Review its findings before making any changes manually in Rigorup.

## Install

You need [Git](https://git-scm.com/downloads), [Node.js 22.13 or newer](https://nodejs.org) and Antigravity with the `agy` command available in a terminal.

1. Close Antigravity completely.
2. Clone the repository into your plugin folder.

   ```sh
   git clone https://github.com/razaaaa72/rigorup-qa-plugin.git rigorup-qa-plugin
   ```
3. Install with `update.cmd` on Windows or `./rigorup-qa-plugin/update.sh` on Mac.
4. Reopen Antigravity. Use the shared Rigorup sign-in by asking it to sign in.

Keep the plugin folder for future updates. Close Antigravity and run the same update command when the plugin offers a new version.

## Use

Choose the `qa_course` prompt and name the course. You can also include an official syllabus PDF path, an optional official mark-scheme PDF path, or a sub-module. Blind answers are collected for all questions before saved answers or explanations are shown. The optional mark-scheme PDF is read after that blind pass.

Examples

- Check Cambridge IGCSE Physics (0625) using `/path/to/0625_syllabus.pdf`.
- Check AQA AS Mathematics (7356) using `/path/to/AQA-7356-SP-2017.pdf` and `/path/to/7356-paper-mark-scheme.pdf`.
- Check only the Speed and Velocity sub-module of Cambridge IGCSE Physics (0625).

The default report folder is `Documents/Rigorup QA/<course>/`. The final reply gives the file path, question count and number of error rows.

## For developers

The server is compiled JavaScript in `server/dist`. Its dependencies are committed with platform-specific native binaries. Do not run `npm install`, since it can remove binaries for other platforms.

```sh
node --test server/test/                       # offline tests against a fake Rigorup
(cd server && npm run skill)                   # regenerate skills/rigorup-qa/SKILL.md
```

The suite includes a synthetic 500-question audit and confirms that all questions reach the single-sheet report without changing the fake database.
