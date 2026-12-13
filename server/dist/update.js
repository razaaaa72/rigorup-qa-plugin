import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
/** Parses "1.2.3" or "v1.2.3"; null for anything else. */
export function parseVersion(text) {
    const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(text.trim());
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}
export function isNewer(candidate, current) {
    const a = parseVersion(candidate);
    const b = parseVersion(current);
    if (!a || !b)
        return false;
    for (let i = 0; i < 3; i++)
        if (a[i] !== b[i])
            return a[i] > b[i];
    return false;
}
/** Highest vX.Y.Z tag in `git ls-remote --tags` output, or null. */
export function latestTag(lsRemote) {
    let best = null;
    for (const line of lsRemote.split(/\r?\n/)) {
        const tag = /\srefs\/tags\/(v\d+\.\d+\.\d+)$/.exec(line.trim())?.[1];
        if (tag && (!best || isNewer(tag, best)))
            best = tag;
    }
    return best ? best.slice(1) : null;
}
export function updateNotice(info, platform = process.platform) {
    const where = info.sourceDir ? `the folder ${info.sourceDir}` : "the rigorup-qa-plugin folder they installed from";
    const how = platform === "win32" ? "double-click update.cmd" : "run ./update.sh in Terminal";
    return (`Update available: Rigorup QA plugin ${info.latest} is out (this is ${info.current}). ` +
        `Tell the reviewer: finish this task, close Antigravity completely, then in ${where} ${how}. They stay signed in.`);
}
/** Plugin root when running from an installed plugin (…/server/dist/update.js → …). */
function pluginRoot() {
    return join(dirname(fileURLToPath(import.meta.url)), "..", "..");
}
/** The update script writes install-source.json ({"dir": "<repo copy>"}) before it installs. */
function readSourceDir() {
    try {
        const file = join(pluginRoot(), "install-source.json");
        if (!existsSync(file))
            return null;
        const dir = JSON.parse(readFileSync(file, "utf8")).dir;
        return typeof dir === "string" && dir.trim() ? dir.trim() : null;
    }
    catch {
        return null;
    }
}
/**
 * Lists the repository's tags with the reviewer's own Git sign-in. Never prompts: no password window,
 * no terminal question; without a saved sign-in (or without Git) it simply fails.
 */
export const gitListTags = (repo) => new Promise((resolve, reject) => {
    execFile("git", ["ls-remote", "--tags", "--refs", repo], {
        timeout: 15_000,
        windowsHide: true,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never", GIT_ASKPASS: "", SSH_ASKPASS: "" },
    }, (error, stdout) => (error ? reject(error) : resolve(stdout)));
});
/**
 * Checks once, in the background, whether the plugin repository has a newer release.
 * Every failure (no Git, offline, no access) means "no notice": the tools never wait for or fail on it.
 */
export class UpdateChecker {
    opts;
    info = null;
    shown = false;
    constructor(opts) {
        this.opts = opts;
    }
    /** Starts the check; resolves when it is done (callers don't need to wait). */
    start() {
        const repo = this.opts.repo?.trim();
        if (!repo)
            return Promise.resolve();
        return (this.opts.listTags ?? gitListTags)(repo).then((out) => {
            const latest = latestTag(out);
            if (latest && isNewer(latest, this.opts.current)) {
                this.info = { latest, current: this.opts.current, sourceDir: (this.opts.sourceDir ?? readSourceDir)() };
            }
        }, () => undefined);
    }
    /**
     * The notice for the first tool reply after a newer release is found, then null.
     * With always (whoami), it is returned on every call.
     */
    takeNotice(always = false) {
        if (!this.info || (this.shown && !always))
            return null;
        this.shown = true;
        return updateNotice(this.info);
    }
}
