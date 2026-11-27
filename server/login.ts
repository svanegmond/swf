import type { IncomingMessage, ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { sessionCookieFlags, type Policy } from "./security.ts";

const escapeHtml = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

const STYLE =
  "body{font:16px system-ui,sans-serif;max-width:26rem;margin:12vh auto;padding:0 1rem;color:#1d1d1f}h1{font-size:1.25rem}label{display:block;margin:1rem 0 .5rem}input{box-sizing:border-box;width:100%;padding:.6rem;font:inherit;border:1px solid #888;border-radius:6px}button{padding:.6rem 1.2rem;font:inherit;border:0;border-radius:6px;background:#1d1d1f;color:#fff}.err{color:#b00020}.hint{color:#555;font-size:.9rem}";

export function loginHtml(error = ""): string {
  const alert = error ? `<p class="err">${escapeHtml(error)}</p>` : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="same-origin">
<title>SWF sign in</title>
<style>${STYLE}</style>
</head>
<body>
<h1>Sign in</h1>
${alert}
<form method="post" action="/login">
<label>Access key<input name="key" type="password" required autofocus autocomplete="off" spellcheck="false"></label>
<button type="submit">Sign in</button>
</form>
<p class="hint">Paste the factory access key from your operator config.</p>
</body>
</html>`;
}

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

function parseForm(body: Buffer): URLSearchParams {
  return new URLSearchParams(body.toString("utf8"));
}

/** Sets the session cookie when the posted key matches `policy.key`; answers with HTML errors on failure. */
export async function handleLoginPost(request: IncomingMessage, response: ServerResponse, policy: Policy, body: Buffer): Promise<void> {
  if (!policy.key) {
    response.writeHead(404, { "content-type": "text/plain" });
    response.end("not found\n");
    return;
  }
  const headers = { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" };
  const type = (request.headers["content-type"] ?? "").toLowerCase();
  if (!type.startsWith("application/x-www-form-urlencoded")) {
    response.writeHead(415, headers);
    response.end(loginHtml("Use the sign-in form."));
    return;
  }
  let params: URLSearchParams;
  try {
    params = parseForm(body);
  } catch {
    response.writeHead(400, headers);
    response.end(loginHtml("Sign-in failed. Try again."));
    return;
  }
  const key = params.get("key")?.trim();
  if (!key) {
    response.writeHead(400, headers);
    response.end(loginHtml("Enter the key."));
    return;
  }
  if (!same(key, policy.key)) {
    response.writeHead(401, headers);
    response.end(loginHtml("Key not accepted. Check it and try again."));
    return;
  }
  const cookieFlags = sessionCookieFlags(request, policy);
  response.writeHead(303, {
    location: "/",
    "set-cookie": `swf_key=${encodeURIComponent(policy.key)}; ${cookieFlags}`,
    "cache-control": "no-store",
  });
  response.end();
}

export function handleLoginGet(response: ServerResponse, error = ""): void {
  response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
  response.end(loginHtml(error));
}