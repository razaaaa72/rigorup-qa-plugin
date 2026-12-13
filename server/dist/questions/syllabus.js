import { UserFacingError } from "../errors.js";
/**
 * The course-code check. A past paper belongs in a course only when its syllabus code (0610 in "0610/22")
 * is one of the syllabus codes in the course name's brackets: "British Cambridge IGCSE Psychology No Tier (0266)"
 * is for 0266, so a 0610 Biology paper is refused before anything is saved. A course name without a code in
 * brackets cannot be checked; the save then says so, and the AI checks the board and subject itself.
 */
const CODE = /^[A-Z0-9]{4}$/;
/** "Cambridge IGCSE Mathematics (0580/0980)" -> ["0580", "0980"]; "IGCSE Biology" -> []. */
export function courseCodes(courseName) {
    const codes = [];
    for (const [, inside] of String(courseName ?? "").matchAll(/\(([^()]*)\)/g)) {
        for (const word of inside.toUpperCase().split(/[^A-Z0-9]+/)) {
            if (CODE.test(word) && /\d/.test(word))
                codes.push(word);
        }
    }
    return [...new Set(codes)];
}
/** "0610 / 22" -> "0610"; "4PH1/1P" -> "4PH1". */
export function syllabusOf(paperCode) {
    return String(paperCode ?? "").replace(/\s+/g, "").toUpperCase().split("/")[0];
}
/**
 * Throws when the paper is for another syllabus than the course; otherwise returns the line for the save's
 * report, which also says when the course name has no code to check against.
 */
export function courseCodeCheck(courseName, paperCode) {
    const name = String(courseName ?? "").trim() || "(no title)";
    const code = String(paperCode ?? "").replace(/\s+/g, "").toUpperCase();
    const syllabus = syllabusOf(code);
    const codes = courseCodes(name);
    if (!codes.length)
        return `Course code check: skipped, because the course name "${name}" has no syllabus code in brackets. Check yourself that paper ${code} is for this course's board, qualification and subject.`;
    if (!codes.includes(syllabus))
        throw new UserFacingError(`Nothing saved. The paper's code ${code} is for syllabus ${syllabus}, but the course "${name}" is for syllabus ${codes.join(" or ")}. A paper for another syllabus does not belong in this course: stop and ask the reviewer to check the paper and the course. Never change the paper details to get past this check.`);
    return `Course code check: paper ${code} is for syllabus ${syllabus}, the course's own.`;
}
