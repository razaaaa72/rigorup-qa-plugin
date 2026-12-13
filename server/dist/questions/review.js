import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { UserFacingError } from "../errors.js";
/**
 * The review after saving (review_questions, check_review_answers). The AI is shown each saved multiple-choice
 * question as Rigorup stores it, with its picture, but without its answer key or explanation and with the options
 * in a new order under new letters. It solves each one again; the server compares its choice with the key.
 * It also judges each question against the course's syllabus ("in" or "out"); "out" flags the question.
 * Which questions belong to a review, the course name and each new question's syllabus point are kept in
 * <stateDir>/reviews.json on this computer.
 */
export const REVIEW_TYPES = new Set(["multiple_choice", "multi_select"]);
/** Questions per review_questions call: each may carry a picture. */
export const REVIEW_PAGE = 8;
const FILE = "reviews.json";
const KEEP = 50;
const LETTERS = ["P", "Q", "R", "S", "T", "U", "V", "W", "X", "Y", "Z"];
const PICTURE_WIDTH = 900;
export const letterAt = (position) => LETTERS[position] ?? `Z${position - LETTERS.length + 2}`;
async function readAll(stateDir) {
    try {
        const data = JSON.parse(await readFile(join(stateDir, FILE), "utf8"));
        return Array.isArray(data?.reviews) ? data.reviews : [];
    }
    catch {
        return [];
    }
}
async function writeAll(stateDir, reviews) {
    await mkdir(stateDir, { recursive: true, mode: 0o700 });
    const file = join(stateDir, FILE);
    const temp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
    await writeFile(temp, `${JSON.stringify({ reviews: reviews.slice(-KEEP) }, null, 1)}\n`, { mode: 0o600 });
    await rename(temp, file);
}
/** Keeps the saved question ids, the course name and the syllabus points under a new review code and returns the code. */
export async function recordReview(stateDir, { courseId, courseName, source, ids, points = [] }) {
    const code = `rv-${randomBytes(3).toString("hex")}`;
    const reviews = await readAll(stateDir);
    reviews.push({ code, created_at: new Date().toISOString(), course_id: courseId, course_name: courseName ?? null, source, ids, points, results: {}, syllabus: {} });
    await writeAll(stateDir, reviews);
    return code;
}
export async function findReview(stateDir, code) {
    const wanted = String(code).trim().toLowerCase();
    const review = (await readAll(stateDir)).find((r) => r.code === wanted);
    if (!review)
        throw new UserFacingError(`No review ${wanted} on this computer. Use the review_code that save_questions gave.`);
    return review;
}
/**
 * Where a review stands: the numbers not yet answered, and the numbers flagged (an answer that differs from the key,
 * unclear, or out of syllabus). A test is made from its questions only once every number is answered.
 */
export function reviewState(review) {
    const results = review.results ?? {};
    const syllabus = review.syllabus ?? {};
    const numbers = review.ids.map((_, i) => i + 1);
    return {
        missing: numbers.filter((n) => !results[n]),
        flagged: numbers.filter((n) => (results[n] && results[n] !== "agree") || syllabus[n] === "out"),
    };
}
async function saveResults(stateDir, code, results, syllabus) {
    const reviews = await readAll(stateDir);
    const review = reviews.find((r) => r.code === code);
    if (!review)
        return;
    review.results = { ...review.results, ...results };
    review.syllabus = { ...review.syllabus, ...syllabus };
    await writeAll(stateDir, reviews);
}
/**
 * The order the options are shown in: shown[k] is the saved position of the option at letter k. Fixed for a
 * question (from its id), and never the saved order, so remembering a letter does not help.
 */
export function optionOrder(id, count) {
    const seed = createHash("sha256").update(String(id)).digest();
    const order = [...Array(count).keys()];
    for (let i = count - 1; i > 0; i--) {
        const j = seed[(count - 1 - i) % seed.length] % (i + 1);
        [order[i], order[j]] = [order[j], order[i]];
    }
    if (count > 1 && order.every((v, i) => v === i))
        order.push(order.shift());
    return order;
}
const typeOf = (tree) => tree.type ?? tree.question_type;
const optionsOf = (tree) => (Array.isArray(tree.answer_options) ? tree.answer_options : []);
const optionText = (option) => String(option?.text ?? "").trim() || "(empty option)";
/** Picture links on the question itself (a saved single question keeps its image_url in images). */
export function pictureLinks(tree) {
    const links = (Array.isArray(tree.images) ? tree.images : []).map((i) => (typeof i === "string" ? i : i?.url));
    if (typeof tree.image_url === "string")
        links.push(tree.image_url);
    return [...new Set(links.filter((u) => typeof u === "string" && u))];
}
/**
 * What the AI sees for one question: the question as a student sees it, never the key or the explanation.
 * pictureLines say which picture below is its own; point is the syllabus point the question was written for.
 */
export function reviewSheet(tree, number, pictureLines = [], point = null) {
    const options = optionsOf(tree);
    const lines = [`Review ${number}. ${typeOf(tree) === "multi_select" ? "More than one option is correct: give every correct letter." : "Exactly one option is correct."}`];
    if (tree.content?.trim())
        lines.push(tree.content.trim());
    const passage = tree.passage?.content ?? tree.paragraph?.content;
    if (typeof passage === "string" && passage.trim())
        lines.push("", `Passage: ${passage.trim()}`);
    else if (tree.paragraph_id)
        lines.push("", "(This question uses a shared reading passage that is not shown here: read it in the PDF.)");
    lines.push(...pictureLines);
    if (typeof point === "string" && point.trim())
        lines.push(`Syllabus point given when it was written: "${point.trim()}"`);
    const order = optionOrder(tree.id, options.length);
    lines.push("Options:", ...order.map((saved, k) => `${letterAt(k)}) ${optionText(options[saved])}`));
    return lines.join("\n");
}
/** A saved picture made small enough for the AI to look at. */
export async function picturePreview(png) {
    const image = await loadImage(png);
    const shrink = Math.min(1, PICTURE_WIDTH / image.width);
    const canvas = createCanvas(Math.max(1, Math.round(image.width * shrink)), Math.max(1, Math.round(image.height * shrink)));
    const g = canvas.getContext("2d");
    g.fillStyle = "white";
    g.fillRect(0, 0, canvas.width, canvas.height);
    g.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.encode("png");
}
const letters = (positions, order) => positions.map((saved) => letterAt(order.indexOf(saved))).sort();
/** Compares one answer with the saved key. */
export function judge(tree, answer) {
    const options = optionsOf(tree);
    const order = optionOrder(tree.id, options.length);
    const key = [...new Set((Array.isArray(tree.correct_answers) ? tree.correct_answers : []).map(Number))].sort((a, b) => a - b);
    const keyText = `${letters(key, order).join(", ")} (${key.map((k) => `"${optionText(options[k])}"`).join(", ")})`;
    const choice = String(answer.choice ?? "").trim();
    if (/^unclear$/i.test(choice))
        return { verdict: "unclear", keyText };
    const picked = choice.toUpperCase().split(/[\s,;/]+/).filter(Boolean);
    const wrong = picked.filter((l) => !order.some((_, k) => letterAt(k) === l));
    if (!picked.length || wrong.length)
        throw new UserFacingError(`Review ${answer.number}: "${choice}" is not one of its option letters (${order.map((_, k) => letterAt(k)).join(", ")}). Send a letter, several letters for a multi-select question, or "unclear".`);
    const chosen = [...new Set(picked.map((l) => order[order.findIndex((_, k) => letterAt(k) === l)]))].sort((a, b) => a - b);
    const chosenText = `${letters(chosen, order).join(", ")} (${chosen.map((k) => `"${optionText(options[k])}"`).join(", ")})`;
    const agree = chosen.length === key.length && chosen.every((k, i) => k === key[i]);
    return { verdict: agree ? "agree" : "disagree", keyText, chosenText };
}
/** "Syllabus: 2 in, 1 out." from the syllabus verdicts by review number. */
export function syllabusCount(syllabus) {
    const values = Object.values(syllabus ?? {});
    return `Syllabus: ${values.filter((v) => v === "in").length} in, ${values.filter((v) => v === "out").length} out.`;
}
/** Saves this round's verdicts (answers and syllabus) and says what is still to check. */
export async function reviewSummary(stateDir, review, verdicts, syllabus = {}) {
    await saveResults(stateDir, review.code, verdicts, syllabus);
    const all = { ...review.results, ...verdicts };
    const inSyllabus = { ...review.syllabus, ...syllabus };
    const count = (v) => Object.values(all).filter((x) => x === v).length;
    const missing = review.ids.map((_, i) => i + 1).filter((n) => !all[n]);
    const flagged = [...new Set([
        ...Object.entries(all).filter(([, v]) => v !== "agree").map(([n]) => Number(n)),
        ...Object.entries(inSyllabus).filter(([, v]) => v === "out").map(([n]) => Number(n)),
    ])].sort((a, b) => a - b);
    const lines = [`So far in ${review.code}: ${count("agree")} agree with the answer key, ${count("disagree")} disagree, ${count("unclear")} unclear, of ${review.ids.length}. ${syllabusCount(inSyllabus)}`];
    if (missing.length)
        lines.push(`Still to check: ${missing.length} (call review_questions with from ${missing[0]}).`);
    else
        lines.push(`Review finished.${flagged.length ? ` Flagged: ${flagged.map((n) => `Review ${n}`).join(", ")}.` : " Nothing flagged."}`);
    return lines.join("\n");
}
