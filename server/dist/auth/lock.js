import { mkdir, rmdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
/** A lock older than this belongs to a process that died mid-refresh. */
const STALE_MS = 30_000;
const WAIT_MS = 40_000;
const POLL_MS = 50;
/**
 * Cross-process lock: `mkdir` is atomic on every OS, so whoever creates the
 * folder holds the lock. Used to serialise Supabase refreshes between the AI
 * clients a reviewer may have open at once (refresh tokens rotate on use).
 */
export function fileLock(stateDir, name = "refresh.lock") {
    const path = join(stateDir, name);
    return async (work) => {
        await mkdir(stateDir, { recursive: true });
        const deadline = Date.now() + WAIT_MS;
        for (;;) {
            try {
                await mkdir(path);
                break;
            }
            catch (error) {
                if (error.code !== "EEXIST")
                    throw error;
                const age = await stat(path).then((s) => Date.now() - s.mtimeMs, () => 0);
                if (age > STALE_MS) {
                    await rmdir(path).catch(() => undefined);
                    continue;
                }
                if (Date.now() > deadline)
                    throw new Error("Another Rigorup sign-in refresh is stuck. Try again.");
                await sleep(POLL_MS);
            }
        }
        try {
            return await work();
        }
        finally {
            await rmdir(path).catch(() => undefined);
        }
    };
}
