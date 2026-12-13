/** An error whose message is safe to show to the reviewer and the AI. */
export class UserFacingError extends Error {
    name = "UserFacingError";
}
export const SIGN_IN_AGAIN = "Your Rigorup sign-in has expired. Run sign_in again.";
export const NOT_SIGNED_IN = "Not signed in to Rigorup. Run sign_in first.";
/** The stored session is gone or Supabase refused it: the reviewer must sign in again. */
export class SignedOutError extends UserFacingError {
    name = "SignedOutError";
    constructor(message = SIGN_IN_AGAIN) {
        super(message);
    }
}
const MAX_DETAIL = 500;
/** Pulls FastAPI's `detail` (string or validation list) out of an error body. Never echoes headers. */
export function backendDetail(body, fallback) {
    let text = fallback;
    if (body && typeof body === "object" && "detail" in body) {
        const detail = body.detail;
        if (typeof detail === "string")
            text = detail;
        else if (Array.isArray(detail)) {
            const parts = detail
                .map((d) => (d && typeof d === "object" && "msg" in d ? String(d.msg) : ""))
                .filter(Boolean);
            if (parts.length)
                text = parts.join("; ");
        }
    }
    return text.length > MAX_DETAIL ? `${text.slice(0, MAX_DETAIL)}…` : text;
}
/** Reads a response body as JSON, or null when it isn't JSON. */
export async function readJson(res) {
    try {
        return await res.json();
    }
    catch {
        return null;
    }
}
