import { spawn } from "node:child_process";
/** Opens a URL in the default browser without a shell. Failure is fine: the URL is also shown. */
export function openBrowser(url) {
    if (!/^http:\/\/127\.0\.0\.1:\d+\/[\w/-]*$/.test(url))
        return;
    const [command, args] = process.platform === "win32"
        ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
        : process.platform === "darwin"
            ? ["open", [url]]
            : ["xdg-open", [url]];
    try {
        const child = spawn(command, args, { detached: true, stdio: "ignore" });
        child.on("error", () => undefined);
        child.unref();
    }
    catch {
        // Shown to the reviewer instead.
    }
}
