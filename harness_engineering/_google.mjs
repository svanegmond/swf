// Shared by gmail.mjs and drive.mjs: a client for one Google upstream through the egress router. The factory holds
// no Google credential and no OAuth state; it reads the egressor's own router origin and key the way the other
// integrations read their settings (see prometheus.mjs), asks the router once what it may reach (`GET /routes`,
// which lists each held upstream with the permissions granted on it: gmail read/label/drafts/send, drive
// read/write/share), and a module registers a tool only when its permission is among them.
const URL_VAR = "SWF_EGRESS_URL";
const KEY_VAR = "SWF_EGRESS_KEY";
const TIMEOUT_MS = 20_000;

function routerOrigin(host) {
  const url = host.env[URL_VAR];
  if (typeof url !== "string" || url.trim().length === 0) return undefined;
  return url.trim().replace(/\/+$/, "");
}

const discoveries = new WeakMap();

/**
 * `GET /routes`, once per host and cached: `Map<upstreamId, { prefix, permissions: Set<string> }>`, or undefined with no
 * router configured or one that cannot answer (one log line; the modules then register no tools until a restart).
 */
function discoverUpstreams(host) {
  if (discoveries.has(host)) return discoveries.get(host);
  const promise = (async () => {
    const origin = routerOrigin(host);
    const key = host.env[KEY_VAR];
    if (!origin || typeof key !== "string" || key.trim().length === 0) return undefined;
    const response = await fetch(`${origin}/routes`, {
      headers: { authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`Egress router /routes answered HTTP ${response.status}`);
    const body = await response.json();
    const upstreams = new Map();
    for (const entry of Array.isArray(body?.routes) ? body.routes : []) {
      if (typeof entry?.id !== "string" || typeof entry?.prefix !== "string") continue;
      upstreams.set(entry.id, { prefix: entry.prefix, permissions: new Set(Array.isArray(entry.permissions) ? entry.permissions : []) });
    }
    return { origin, key, upstreams };
  })().catch((error) => {
    console.error(`[google] egress router unavailable (${error instanceof Error ? error.message : "request failed"}); Google tools stay unregistered until restart`);
    return undefined;
  });
  discoveries.set(host, promise);
  return promise;
}

/**
 * A client for one Google upstream (`google-gmail` or `google-drive`) through the router, or undefined when the
 * egressor holds no grant on it at all. `permissions` lists what this egressor may do on it; a module
 * checks `client.permissions.has(permission)` before registering a tool that needs that permission.
 */
export async function useGoogle(host, upstreamId) {
  const found = await discoverUpstreams(host);
  if (!found) return undefined;
  const upstream = found.upstreams.get(upstreamId);
  if (!upstream) return undefined;
  const base = `${found.origin}${upstream.prefix}`;

  async function request(path, init = {}) {
    const response = await fetch(`${base}/${path}`, {
      ...init,
      headers: { ...init.headers, authorization: `Bearer ${found.key}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.status === 403) throw new Error("This egressor is not granted that capability on the router.");
    if (response.status === 503) throw new Error("Google login is unavailable on the router.");
    if (!response.ok) {
      let text = "";
      let readError = "";
      try {
        text = await response.text();
      } catch (error) {
        readError = error instanceof Error ? error.message : String(error);
      }
      let detail;
      if (text) {
        try {
          const parsed = JSON.parse(text);
          if (typeof parsed?.error?.message === "string" && parsed.error.message.trim()) {
            detail = parsed.error.message.trim();
          }
        } catch {
          // non-JSON response body; fall back to bounded text snippet below
        }
      }
      if (!detail) {
        const collapsed = text.replace(/\s+/g, " ").trim();
        const snippet = collapsed.length > 200 ? `${collapsed.slice(0, 200)}…` : collapsed;
        detail = snippet || (readError ? `body unreadable: ${readError}` : "no detail");
      }
      throw new Error(`Google answered ${response.status}: ${detail}`);
    }
    return response;
  }

  /** JSON in, JSON out; a body-less success (Gmail batchModify answers 204) is {}. */
  async function json(path, init = {}) {
    const response = await request(path, init.body && typeof init.body === "string" ? { ...init, headers: { "content-type": "application/json", ...init.headers } } : init);
    const body = await response.text();
    return body ? JSON.parse(body) : {};
  }

  return { permissions: upstream.permissions, request, json };
}
