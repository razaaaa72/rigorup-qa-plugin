import { z } from "zod";
import { backendDetail, readJson } from "../errors.js";
/** Backend `LoginResponse` (backend/app/routers/auth.py). Extra fields are ignored. */
const loginResponse = z.object({
    access_token: z.string().min(1),
    refresh_token: z.string().min(1),
    expires_at: z.number(),
    user: z.object({
        id: z.string(),
        email: z.string().nullish(),
        phone: z.string().nullish(),
        organization_id: z.string().nullish(),
    }),
    role: z.string(),
});
export const STAFF_ROLES = new Set(["teacher", "manager", "admin"]);
export const STUDENT_REFUSAL = "This tool is for the Rigorup academic team. Sign in with your team account.";
/**
 * Calls the existing POST /api/auth/login. No Origin header is sent, so the
 * backend's subdomain guard does not apply. The password is passed straight
 * through and is never logged or returned.
 */
export async function loginWithPassword(config, identifier, password, fetchImpl = fetch) {
    let res;
    try {
        res = await fetchImpl(`${config.apiUrl}/api/auth/login`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ identifier, password }),
            signal: AbortSignal.timeout(30_000),
        });
    }
    catch {
        return { ok: false, message: "Could not reach Rigorup. Check your connection and try again." };
    }
    const body = await readJson(res);
    if (!res.ok) {
        const fallback = res.status === 429 ? "Too many attempts. Wait a minute and try again." : "Sign-in failed. Try again.";
        return { ok: false, message: backendDetail(body, fallback) };
    }
    const parsed = loginResponse.safeParse(body);
    if (!parsed.success)
        return { ok: false, message: "Rigorup sent an unexpected reply. Try again." };
    const data = parsed.data;
    if (!STAFF_ROLES.has(data.role))
        return { ok: false, message: STUDENT_REFUSAL };
    return {
        ok: true,
        result: {
            accessToken: data.access_token,
            refreshToken: data.refresh_token,
            expiresAt: data.expires_at,
            profile: {
                userId: data.user.id,
                email: data.user.email ?? null,
                phone: data.user.phone ?? null,
                role: data.role,
                organizationId: data.user.organization_id ?? null,
            },
        },
    };
}
