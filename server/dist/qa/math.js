import katex from "katex";
/**
 * The maths and formatting checks. The splitter is a copy of the Teacher dashboard's own
 * (Teacher/src/lib/katexContent.ts splitMathContent, KaTeX 0.16.22), so a question is judged exactly as the
 * dashboard and the student app render it: each maths span goes to KaTeX, which either renders it or fails.
 */
const isEscapedDelimiter = (text, index) => {
    let backslashCount = 0;
    for (let cursor = index - 1; cursor >= 0 && text[cursor] === "\\"; cursor -= 1)
        backslashCount += 1;
    return backslashCount % 2 === 1;
};
const isLikelyInlineMath = (value) => {
    const trimmed = value.trim();
    if (!trimmed)
        return false;
    if (/^\d/.test(trimmed)) {
        const hasMathStructure = /[\\^_{}[\]()]/.test(trimmed) || /[+\-=/<>*]/.test(trimmed);
        if (!hasMathStructure && /\s[A-Za-z]{3,}/.test(trimmed))
            return false;
    }
    return true;
};
const scanClosingDollar = (text, startIndex) => {
    for (let index = startIndex; index < text.length; index += 1) {
        if (text[index] === "$" && !isEscapedDelimiter(text, index)) {
            if (index + 1 < text.length && /\d/.test(text[index + 1]))
                return { status: "rejected", resumeIndex: index + 1 };
            return { status: "closed", closingIndex: index };
        }
    }
    return { status: "unterminated" };
};
const findClosingDelimiter = (text, delimiter, startIndex) => {
    for (let index = startIndex; index < text.length; index += 1) {
        if (text.startsWith(delimiter, index) && !isEscapedDelimiter(text, index))
            return index;
    }
    return -1;
};
/** The dashboard's splitter: text, inline and block parts in source order. */
export function splitMathContent(text) {
    const parts = [];
    let textStart = 0;
    let cursor = 0;
    const appendText = (endIndex) => {
        if (endIndex > textStart)
            parts.push({ type: "text", content: text.slice(textStart, endIndex) });
    };
    while (cursor < text.length) {
        const isBlockDollar = text.startsWith("$$", cursor) && !isEscapedDelimiter(text, cursor);
        const isBlockBracket = text.startsWith("\\[", cursor) && !isEscapedDelimiter(text, cursor);
        const isInlineParen = text.startsWith("\\(", cursor) && !isEscapedDelimiter(text, cursor);
        const isInlineDollar = text[cursor] === "$" && !isBlockDollar && !isEscapedDelimiter(text, cursor);
        if (!isBlockDollar && !isBlockBracket && !isInlineParen && !isInlineDollar) {
            cursor += 1;
            continue;
        }
        const closingDelimiter = isBlockDollar ? "$$" : isBlockBracket ? "\\]" : isInlineParen ? "\\)" : "$";
        const openerLength = closingDelimiter.length;
        const contentStart = cursor + openerLength;
        let closingIndex;
        if (isInlineDollar) {
            const scan = scanClosingDollar(text, contentStart);
            if (scan.status === "rejected") {
                cursor = scan.resumeIndex;
                continue;
            }
            if (scan.status === "unterminated") {
                cursor += openerLength;
                continue;
            }
            closingIndex = scan.closingIndex;
        }
        else {
            closingIndex = findClosingDelimiter(text, closingDelimiter, contentStart);
            if (closingIndex < 0) {
                cursor += openerLength;
                continue;
            }
        }
        if (closingIndex === contentStart) {
            cursor += openerLength;
            continue;
        }
        const content = text.slice(contentStart, closingIndex);
        if (isInlineDollar && !isLikelyInlineMath(content)) {
            cursor += 1;
            continue;
        }
        appendText(cursor);
        parts.push({ type: isBlockDollar || isBlockBracket ? "block" : "inline", content });
        cursor = closingIndex + closingDelimiter.length;
        textStart = cursor;
    }
    appendText(text.length);
    return parts;
}
/** LaTeX commands that are meant as maths: shown as raw text when they sit outside a maths span. */
const RAW_COMMAND = /\\(?:d?frac|tfrac|times|div|sqrt|cdot|pm|mp|le|leq|ge|geq|neq|ne|approx|equiv|propto|infty|sum|prod|int|lim|log|ln|sin|cos|tan|alpha|beta|gamma|delta|Delta|epsilon|theta|lambda|mu|pi|rho|sigma|Sigma|tau|phi|omega|Omega|degree|circ|text|mathrm|mathbf|left|right|begin|end|rightarrow|leftarrow|to|overline|vec|hat|bar|quad|ce)(?![A-Za-z])/;
const short = (s, n = 120) => {
    const one = String(s).replace(/\s+/g, " ").trim();
    return one.length > n ? `${one.slice(0, n)}…` : one;
};
/**
 * Every formatting problem in one text field, each as a sentence naming what is wrong and where.
 * Checks: a maths span KaTeX cannot render; LaTeX written outside a maths span (shown as raw code); a maths span
 * that is really prose (two dollar signs used as currency, rendered as joined italic letters); a delimiter that
 * opens and never closes; a literal "\n"; the replacement character; a Markdown table whose rows do not match.
 */
export function formatProblems(text, field) {
    const value = typeof text === "string" ? text : "";
    if (!value)
        return [];
    const problems = [];
    const parts = splitMathContent(value);
    for (const part of parts) {
        if (part.type === "text") {
            const raw = RAW_COMMAND.exec(part.content);
            if (raw)
                problems.push(`${field}: "${raw[0]}" is outside a maths span, so it shows as raw code ("${short(part.content.slice(Math.max(0, raw.index - 30), raw.index + 40), 80)}")`);
            const newline = /(^|[^\\])\\n/.exec(part.content);
            if (newline)
                problems.push(`${field}: it has a literal "\\n" where a line break was meant ("${short(part.content.slice(Math.max(0, newline.index - 20), newline.index + 30), 60)}")`);
            for (const opener of ["\\(", "\\[", "$$"]) {
                const at = part.content.indexOf(opener);
                if (at >= 0 && !isEscapedDelimiter(part.content, at))
                    problems.push(`${field}: the maths opened with ${opener} is never closed ("${short(part.content.slice(at, at + 60), 70)}")`);
            }
            continue;
        }
        try {
            katex.renderToString(part.content, { displayMode: part.type === "block", throwOnError: true });
        }
        catch (error) {
            const message = error instanceof Error ? error.message.replace(/^KaTeX parse error:\s*/, "") : "it does not render";
            problems.push(`${field}: the maths "${short(part.content, 80)}" does not render (KaTeX: ${short(message, 160)})`);
            continue;
        }
        if (part.type === "inline" && !/[\\=+\-/^_<>*()]/.test(part.content) && (part.content.match(/(?:^|\s)[A-Za-z]{3,}(?=\s|$|[.,;:])/g) ?? []).length >= 3)
            problems.push(`${field}: "$${short(part.content, 80)}$" is read as maths but is prose (dollar signs used for money?), so it shows as joined italic letters`);
    }
    if (value.includes("�"))
        problems.push(`${field}: it has a broken character (�)`);
    problems.push(...tableProblems(value, field));
    return problems;
}
const SEPARATOR = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;
const cells = (line) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").length;
/** A Markdown table (rows starting with | around a | --- | line) whose rows do not all have the header's cells. */
function tableProblems(text, field) {
    const lines = text.split(/\r?\n/);
    const problems = [];
    for (let i = 1; i < lines.length; i++) {
        if (!(lines[i].includes("-") && SEPARATOR.test(lines[i]) && lines[i - 1].trim().startsWith("|")))
            continue;
        const width = cells(lines[i - 1]);
        if (cells(lines[i]) !== width)
            problems.push(`${field}: the table's separator row has ${cells(lines[i])} cells but its header has ${width}`);
        for (let j = i + 1; j < lines.length && lines[j].trim().startsWith("|"); j++) {
            if (cells(lines[j]) !== width) {
                problems.push(`${field}: table row "${short(lines[j], 60)}" has ${cells(lines[j])} cells but the header has ${width}`);
                break;
            }
        }
    }
    return problems;
}
