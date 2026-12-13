import { randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { envLine } from "../config.js";
import { loginWithPassword } from "./login.js";
const MAX_BODY = 8 * 1024;
const FIVE_MINUTES = 5 * 60_000;
const token = () => randomBytes(24).toString("hex");
function sameToken(a, b) {
    const left = Buffer.from(a);
    const right = Buffer.from(b);
    return left.length === right.length && timingSafeEqual(left, right);
}
const escapeHtml = (text) => text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
function readBody(req) {
    return new Promise((resolve) => {
        let size = 0;
        const chunks = [];
        req.on("data", (chunk) => {
            size += chunk.length;
            if (size > MAX_BODY) {
                resolve(null);
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
        req.on("error", () => resolve(null));
    });
}
const STYLE = `
:root{color-scheme:light}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#f9fafb;color:#111827;
font:15px/1.5 Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif}
main{width:min(400px,calc(100vw - 32px));background:#fff;border:1px solid #e5e7eb;border-radius:12px;
padding:28px;box-shadow:0 1px 2px rgba(16,24,40,.04),0 4px 16px rgba(16,24,40,.04)}
h1{font-size:18px;font-weight:600;margin:0 0 4px}
p{margin:0;color:#4b5563}
.env{display:inline-block;margin-bottom:16px;padding:2px 8px;border-radius:6px;background:#f3f4f6;
color:#374151;font-size:12px;font-weight:500}
label{display:block;margin:16px 0 6px;font-size:13px;font-weight:500;color:#374151}
input{width:100%;height:40px;padding:0 12px;border:1px solid #d1d5db;border-radius:8px;font:inherit;color:inherit;
transition:border-color .15s ease,box-shadow .15s ease}
input:focus{outline:none;border-color:#6366f1;box-shadow:0 0 0 3px rgba(99,102,241,.15)}
button{margin-top:20px;width:100%;height:40px;border:0;border-radius:8px;background:#111827;color:#fff;
font:inherit;font-weight:500;cursor:pointer;transition:background-color .15s ease}
button:hover{background:#1f2937}
button:focus-visible{outline:2px solid #6366f1;outline-offset:2px}
.error{margin-top:16px;padding:10px 12px;border-radius:8px;background:#fef2f2;color:#991b1b;font-size:13px}
.note{margin-top:16px;font-size:12px;color:#6b7280}
`;
function page(title, body) {
    return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title>
<style>${STYLE}</style></head><body><main>${body}</main></body></html>`;
}
function formPage(env, action, csrf, message, identifier = "") {
    return page("Sign in to Rigorup MCP", `<span class="env">${escapeHtml(env)}</span>
<h1>Sign in to Rigorup</h1>
<p>Your AI assistant will use this account to check questions. Your password stays on this computer and goes only to Rigorup.</p>
<form method="post" action="${escapeHtml(action)}" autocomplete="on">
<input type="hidden" name="csrf" value="${escapeHtml(csrf)}">
<label for="identifier">Email or phone</label>
<input id="identifier" name="identifier" type="text" autocomplete="username" required maxlength="254" value="${escapeHtml(identifier)}" autofocus>
<label for="password">Password</label>
<input id="password" name="password" type="password" autocomplete="current-password" required maxlength="256">
${message ? `<div class="error" role="alert">${escapeHtml(message)}</div>` : ""}
<button type="submit">Sign in</button>
</form>
<p class="note">This page closes itself 5 minutes after it opened.</p>`);
}
const SECURITY_HEADERS = {
    "Cache-Control": "no-store",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
};
function send(res, status, html) {
    res.writeHead(status, { ...SECURITY_HEADERS, "Content-Type": "text/html; charset=utf-8" });
    res.end(html);
}
/**
 * Serves a one-time sign-in page on 127.0.0.1. The password is typed into the
 * browser, posted to this server, and forwarded to POST /api/auth/login; it
 * never passes through the terminal or the AI.
 */
export async function startLoginServer(deps) {
    const pathToken = token();
    const csrf = token();
    const path = `/signin/${pathToken}`;
    const env = envLine(deps.config);
    let port = 0;
    let busy = false;
    let finished = false;
    let settle;
    const done = new Promise((resolve) => (settle = resolve));
    const server = createServer(async (req, res) => {
        // DNS rebinding: a page on evil.com resolving to 127.0.0.1 still sends Host: evil.com.
        if (req.headers.host !== `127.0.0.1:${port}`)
            return send(res, 403, page("Forbidden", "<p>Forbidden.</p>"));
        if (finished)
            return send(res, 410, page("Signed in", "<h1>This sign-in page has closed.</h1>"));
        const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
        if (url.pathname !== path)
            return send(res, 404, page("Not found", "<p>Not found.</p>"));
        if (req.method === "GET")
            return send(res, 200, formPage(env, path, csrf));
        if (req.method !== "POST")
            return send(res, 405, page("Not allowed", "<p>Not allowed.</p>"));
        const raw = await readBody(req);
        if (raw === null)
            return send(res, 413, page("Too large", "<p>Request too large.</p>"));
        const form = new URLSearchParams(raw);
        if (!sameToken(form.get("csrf") ?? "", csrf))
            return send(res, 403, page("Forbidden", "<p>Forbidden.</p>"));
        const identifier = (form.get("identifier") ?? "").trim();
        const password = form.get("password") ?? "";
        if (identifier.length < 3 || !password) {
            return send(res, 400, formPage(env, path, csrf, "Enter your email or phone and your password.", identifier));
        }
        if (busy)
            return send(res, 409, formPage(env, path, csrf, "Signing in already. Wait a moment.", identifier));
        busy = true;
        try {
            const attempt = await loginWithPassword(deps.config, identifier, password, deps.fetch);
            if (!attempt.ok)
                return send(res, 401, formPage(env, path, csrf, attempt.message, identifier));
            await deps.session.signInWithTokens(attempt.result);
            finished = true;
            const who = attempt.result.profile.email ?? attempt.result.profile.phone ?? identifier;
            res.on("finish", () => close({ status: "signed_in", profile: attempt.result.profile }));
            return send(res, 200, page("Signed in", `<span class="env">${escapeHtml(env)}</span><h1>Signed in</h1><p>Signed in as ${escapeHtml(who)}. You can close this tab and go back to your AI assistant.</p>`));
        }
        catch {
            return send(res, 500, formPage(env, path, csrf, "Could not save your sign-in on this computer. Try again.", identifier));
        }
        finally {
            busy = false;
        }
    });
    const timer = setTimeout(() => close({ status: "timeout" }), deps.timeoutMs ?? FIVE_MINUTES);
    timer.unref();
    function close(outcome = { status: "closed" }) {
        clearTimeout(timer);
        finished = true;
        server.close();
        server.closeAllConnections();
        settle(outcome);
    }
    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => resolve());
    });
    port = server.address().port;
    return { url: `http://127.0.0.1:${port}${path}`, done, close: () => close() };
}
