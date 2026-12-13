import { AsyncEntry } from "@napi-rs/keyring";
import { z } from "zod";
export const profileSchema = z.object({
    userId: z.string(),
    email: z.string().nullable(),
    phone: z.string().nullable(),
    role: z.string(),
    organizationId: z.string().nullable(),
});
/**
 * What survives a restart. Only the refresh token is secret; the access token is
 * never stored (Windows caps a credential at 2,560 bytes, and it is short-lived).
 */
export const storedSessionSchema = z.object({
    refreshToken: z.string().min(1),
    profile: profileSchema,
    env: z.string(),
    apiHost: z.string(),
    savedAt: z.string(),
});
const SERVICE = "rigorup-mcp";
/** OS credential store: Windows Credential Manager, macOS Keychain, Linux Secret Service. */
export class KeyringStore {
    entry;
    constructor(config) {
        this.entry = new AsyncEntry(SERVICE, `${config.env}@${config.apiHost}`);
    }
    async load() {
        const raw = await this.entry.getPassword();
        if (!raw)
            return null;
        try {
            const parsed = storedSessionSchema.safeParse(JSON.parse(raw));
            return parsed.success ? parsed.data : null;
        }
        catch {
            return null;
        }
    }
    async save(session) {
        await this.entry.setPassword(JSON.stringify(storedSessionSchema.parse(session)));
    }
    async clear() {
        try {
            await this.entry.deleteCredential();
        }
        catch {
            // Nothing stored: already signed out.
        }
    }
}
/** For tests, and shared between two managers to act like two processes. */
export class MemoryStore {
    value = null;
    async load() {
        return this.value ? { ...this.value } : null;
    }
    async save(session) {
        this.value = { ...session };
    }
    async clear() {
        this.value = null;
    }
}
