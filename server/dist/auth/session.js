import { z } from "zod";
import { NOT_SIGNED_IN, SignedOutError, UserFacingError } from "../errors.js";
/** Refresh this long before the access token expires. */
const EARLY_MS = 60_000;
const TIMEOUT_MS = 30_000;
const refreshResponse = z.object({
    access_token: z.string().min(1),
    refresh_token: z.string().min(1),
    expires_at: z.number().optional(),
    expires_in: z.number().optional(),
});
/**
 * Owns the reviewer's Rigorup session in this process. The access token lives
 * only in memory; the refresh token lives in the store and is always re-read
 * under the lock before use, because another AI client may have rotated it.
 */
export class SessionManager {
    deps;
    access = null;
    inflight = null;
    fetch;
    now;
    constructor(deps) {
        this.deps = deps;
        this.fetch = deps.fetch ?? fetch;
        this.now = deps.now ?? Date.now;
    }
    /** Reads the store only; never calls the network. */
    async status() {
        const stored = await this.deps.store.load();
        if (!stored) {
            this.access = null;
            return { signedIn: false };
        }
        return { signedIn: true, profile: stored.profile };
    }
    async getAccessToken() {
        if (this.access && this.now() < this.access.expiresAtMs - EARLY_MS)
            return this.access.token;
        return this.refresh();
    }
    /** After an API 401: drop the in-memory token and get a new one. */
    async forceRefresh() {
        this.access = null;
        return this.refresh();
    }
    async signInWithTokens(result) {
        await this.deps.lock(() => this.deps.store.save({
            refreshToken: result.refreshToken,
            profile: result.profile,
            env: this.deps.config.env,
            apiHost: this.deps.config.apiHost,
            savedAt: new Date(this.now()).toISOString(),
        }));
        this.access = { token: result.accessToken, expiresAtMs: result.expiresAt * 1000 };
    }
    /** Clears the stored session and, best effort, ends this session at Supabase (only this one). */
    async signOut() {
        const token = this.access?.token;
        this.access = null;
        await this.deps.lock(() => this.deps.store.clear());
        if (!token)
            return;
        try {
            await this.fetch(`${this.deps.config.supabaseUrl}/auth/v1/logout?scope=local`, {
                method: "POST",
                headers: { apikey: this.deps.config.supabaseAnonKey, Authorization: `Bearer ${token}` },
                signal: AbortSignal.timeout(5_000),
            });
        }
        catch {
            // Signed out locally either way.
        }
    }
    /** The backend refused a fresh token: the session is no good. */
    async expire() {
        this.access = null;
        await this.deps.lock(() => this.deps.store.clear());
    }
    refresh() {
        // One refresh at a time in this process; other processes wait on the lock.
        this.inflight ??= this.deps.lock(() => this.refreshLocked()).finally(() => {
            this.inflight = null;
        });
        return this.inflight;
    }
    async refreshLocked() {
        const stored = await this.deps.store.load();
        if (!stored) {
            this.access = null;
            throw new SignedOutError(NOT_SIGNED_IN);
        }
        let res;
        try {
            res = await this.fetch(`${this.deps.config.supabaseUrl}/auth/v1/token?grant_type=refresh_token`, {
                method: "POST",
                headers: { apikey: this.deps.config.supabaseAnonKey, "Content-Type": "application/json" },
                body: JSON.stringify({ refresh_token: stored.refreshToken }),
                signal: AbortSignal.timeout(TIMEOUT_MS),
            });
        }
        catch {
            throw new UserFacingError("Could not reach Rigorup sign-in. Check your connection and try again.");
        }
        if (res.status === 400 || res.status === 401) {
            // Refresh token revoked, reused or expired. Keeping it would only fail again.
            this.access = null;
            await this.deps.store.clear();
            throw new SignedOutError();
        }
        if (!res.ok)
            throw new UserFacingError(`Rigorup sign-in is unavailable (${res.status}). Try again.`);
        const parsed = refreshResponse.safeParse(await res.json().catch(() => null));
        if (!parsed.success)
            throw new UserFacingError("Rigorup sign-in sent an unexpected reply. Try again.");
        const body = parsed.data;
        const expiresAtMs = body.expires_at !== undefined
            ? body.expires_at * 1000
            : this.now() + (body.expires_in ?? 3600) * 1000;
        await this.deps.store.save({
            ...stored,
            refreshToken: body.refresh_token,
            savedAt: new Date(this.now()).toISOString(),
        });
        this.access = { token: body.access_token, expiresAtMs };
        return body.access_token;
    }
}
