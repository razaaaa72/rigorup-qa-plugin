import { randomBytes } from "node:crypto";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { UserFacingError } from "../errors.js";
/**
 * Each audit is kept in <stateDir>/qa/<code>.json on this computer, so a long audit survives a new chat or a
 * restart: everything the AI sent (blind answers, checks, confirmations), the reviewer's decisions and what was
 * done. Written to a temporary file first and renamed, so a crash never leaves half a file.
 */
const DIR = "qa";
export const codePattern = /^qa-[0-9a-f]{6}$/;
export const newCode = () => `qa-${randomBytes(3).toString("hex")}`;
const fileOf = (stateDir, code) => join(stateDir, DIR, `${code}.json`);
export async function saveAudit(stateDir, audit) {
    await mkdir(join(stateDir, DIR), { recursive: true, mode: 0o700 });
    const file = fileOf(stateDir, audit.code);
    const temp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
    audit.updated_at = new Date().toISOString();
    await writeFile(temp, `${JSON.stringify(audit)}\n`, { mode: 0o600 });
    await rename(temp, file);
}
export async function loadAudit(stateDir, code) {
    const wanted = String(code ?? "").trim().toLowerCase();
    if (!codePattern.test(wanted))
        throw new UserFacingError(`"${String(code).slice(0, 40)}" is not an audit code. Audit codes look like "qa-1a2b3c" (start_audit gives one; audit_status lists them).`);
    try {
        return JSON.parse(await readFile(fileOf(stateDir, wanted), "utf8"));
    }
    catch {
        throw new UserFacingError(`No audit ${wanted} on this computer. audit_status lists the audits kept here.`);
    }
}
/** The audits on this computer, newest first: code, course, when, and how far each got. */
export async function listAudits(stateDir) {
    let names = [];
    try {
        names = (await readdir(join(stateDir, DIR))).filter((n) => /^qa-[0-9a-f]{6}\.json$/.test(n));
    }
    catch {
        return [];
    }
    const audits = [];
    for (const name of names) {
        try {
            audits.push(JSON.parse(await readFile(join(stateDir, DIR, name), "utf8")));
        }
        catch {
            // A file that cannot be read is skipped.
        }
    }
    return audits.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
}
