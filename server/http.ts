import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, join, normalize } from "node:path";
import { pipeline } from "node:stream/promises";
import type { HostRegistry } from "./host.ts";
import { handleLoginGet, handleLoginPost } from "./login.ts";
import { authRole, check, keysConfigured, presentsKey, sessionCookieFlags, type Policy } from "./security.ts";
import type { WorkspaceService } from "./workspace.ts";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".map": "application/json",
};

const ASSET_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".svg": "image/svg+xml",
};

const MAX_BODY = 1_000_000;

async function readBody(request: import("node:http").IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new Error("request body too large");
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

type HttpOptions = { clientDist: string; health: () => object; policy: Policy; host: HostRegistry; workspace: WorkspaceService };

/**
 * Serves the built client from client/dist, /api/health, /metrics, workspace files under /w/, and the routes extensions register under /x/.
 * Every request passes the Host and Origin checks; all but the health probe also need the key when one is set.
 */
export function createHttpServer(options: HttpOptions): Server {
  const { clientDist, health, policy, host, workspace } = options;
  return createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://x");
    const deny = (status: number, message: string) => {
      response.writeHead(status, { "content-type": "text/plain" });
      response.end(`${message}\n`);
    };
    try {
      const verdict = check(policy, request, false);
      if (!verdict.ok) return deny(verdict.status, verdict.message);
      if (url.pathname === "/api/health") {
        response.writeHead(200, { "content-type": "application/json" });
        return void response.end(JSON.stringify(health()));
      }
      if (policy.key && url.pathname === "/login") {
        if (request.method === "GET") {
          if (authRole(policy, request) === "admin") {
            response.writeHead(302, { location: "/" });
            return void response.end();
          }
          const queryKey = url.searchParams.get("key");
          if (queryKey !== null) {
            if (queryKey === policy.key) {
              const cookieFlags = sessionCookieFlags(request, policy);
              response.writeHead(302, {
                location: "/",
                "set-cookie": `swf_key=${encodeURIComponent(policy.key)}; ${cookieFlags}`,
              });
              return void response.end();
            }
            handleLoginGet(response, "Key not accepted. Check it and try again.");
            return;
          }
          handleLoginGet(response);
          return;
        }
        if (request.method === "POST") return void (await handleLoginPost(request, response, policy, await readBody(request)));
        response.writeHead(405, { allow: "GET, POST", "content-type": "text/plain" });
        return void response.end("method not allowed\n");
      }
      const role = authRole(policy, request);
      // The one route a caller without a key may read: the public series, counts only. A valid key reads every series; a wrong key is refused below.
      if (url.pathname === "/metrics" && (role !== "none" || !presentsKey(request))) {
        response.writeHead(200, { "content-type": "text/plain; version=0.0.4" });
        return void response.end(await host.metrics.render(role === "none" ? "public" : "all"));
      }
      if (keysConfigured(policy) && role === "none") {
        const sentBearer = request.headers.authorization !== undefined;
        if (policy.key && request.method === "GET" && url.pathname === "/" && !sentBearer) {
          response.writeHead(302, { location: "/login" });
          return void response.end();
        }
        return deny(401, "missing or wrong key (open /login, or send a Bearer header)");
      }

      const asset = workspaceAssetRel(request.url ?? "/");
      if (asset.kind === "bad") return deny(400, "bad path");
      if (asset.kind === "file") {
        await serveWorkspace(workspace, request, response, asset.rel, deny);
        return;
      }

      if (url.pathname.startsWith("/x/")) {
        const handler = host.find(request.method ?? "GET", url.pathname);
        if (!handler) return deny(404, "no such route");
        const body = await readBody(request);
        const result = (await handler({ method: request.method ?? "GET", path: url.pathname, query: url.searchParams, headers: request.headers, body, json: () => JSON.parse(body.toString("utf8") || "null") })) ?? {};
        const payload = result.body === undefined ? "" : typeof result.body === "string" ? result.body : JSON.stringify(result.body);
        response.writeHead(result.status ?? 200, { "content-type": typeof result.body === "object" ? "application/json" : "text/plain", ...result.headers });
        return void response.end(payload);
      }

      const rel = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, "");
      if (rel.startsWith("..")) return deny(400, "bad path");
      const target = rel === "" ? "index.html" : rel;
      try {
        const body = await readFile(join(clientDist, target));
        response.writeHead(200, { "content-type": TYPES[extname(target)] ?? "application/octet-stream", "cache-control": "no-cache" });
        return void response.end(body);
      } catch {
        // a missing build asset is a 404, not the shell: an open tab asking for an old chunk must fail, not get HTML where it wants JavaScript
        if (target.startsWith("assets/")) return deny(404, "no such asset");
        // unknown paths fall back to the app shell, which is the whole app
      }
      try {
        const shell = await readFile(join(clientDist, "index.html"));
        response.writeHead(200, { "content-type": TYPES[".html"], "cache-control": "no-cache" });
        response.end(shell);
      } catch {
        deny(503, "client not built: run `npm run build`");
      }
    } catch (error) {
      if (!response.headersSent) deny(500, `route failed: ${(error as Error).message}`);
      else response.end();
    }
  });
}

type AssetRoute = { kind: "skip" } | { kind: "bad" } | { kind: "file"; rel: string };

/** Use the raw request path. `new URL().pathname` collapses `/w/../` before this handler can refuse it. */
function workspaceAssetRel(requestUrl: string): AssetRoute {
  const raw = requestUrl.split("?")[0] ?? "/";
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    return raw === "/w" || raw.startsWith("/w/") ? { kind: "bad" } : { kind: "skip" };
  }
  if (decoded !== "/w" && !decoded.startsWith("/w/")) return { kind: "skip" };
  return { kind: "file", rel: decoded.slice("/w/".length) };
}

async function serveWorkspace(workspace: WorkspaceService, request: IncomingMessage, response: ServerResponse, rel: string, deny: (status: number, message: string) => void): Promise<void> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.writeHead(405, { allow: "GET, HEAD", "content-type": "text/plain" });
    response.end("method not allowed\n");
    return;
  }
  let abs: string;
  let name: string;
  try {
    const located = workspace.resolvePath(rel);
    abs = located.abs;
    name = located.rel;
  } catch {
    deny(400, "bad path");
    return;
  }
  let size: number;
  try {
    const info = await stat(abs);
    if (!info.isFile()) {
      deny(404, "not found");
      return;
    }
    size = info.size;
  } catch {
    deny(404, "not found");
    return;
  }
  const contentType = ASSET_TYPES[extname(name).toLowerCase()] ?? "application/octet-stream";
  const headers: Record<string, string> = {
    "content-type": contentType,
    "content-length": String(size),
    "x-content-type-options": "nosniff",
    "cache-control": "no-cache",
  };
  if (contentType === "application/octet-stream") headers["content-disposition"] = "attachment";
  if (contentType === "image/svg+xml") headers["content-security-policy"] = "default-src 'none'; sandbox";
  response.writeHead(200, headers);
  if (request.method === "HEAD") {
    response.end();
    return;
  }
  await pipeline(createReadStream(abs), response);
}
