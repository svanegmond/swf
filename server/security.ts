import type { IncomingMessage } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

/**
 * Who may talk to this server. The UI has no login by design, so on a shared network (ZeroTier) the controls are the
 * Host allow-list (DNS rebinding), the Origin check (a web page open in your browser must not drive the WebSocket),
 * and optional bearer keys: `SWF_KEY` (admin) and `SWF_READONLY_KEY` (read-only RPC and observability routes).
 */
export type Policy = {
  /** Host names (no port) accepted besides loopback. "*" accepts any. */
  allowedHosts: string[];
  /** Admin key: full browser and WebSocket access when set. */
  key?: string;
  /** Read-only key: health, metrics, /w/*, watch/unwatch, and read-class operations only. */
  readonlyKey?: string;
  /** When true, trust `X-Forwarded-Proto: https` for `Secure` session cookies. */
  trustProxy: boolean;
  /** When true, boot fails if `SWF_KEY` is unset. */
  requireKey: boolean;
};

export type AuthRole = "admin" | "readonly" | "none";

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function validatePolicy(policy: Policy): void {
  if (policy.requireKey && !policy.key) throw new Error("SWF_REQUIRE_KEY is set but SWF_KEY is empty");
  if (policy.key && policy.readonlyKey && same(policy.key, policy.readonlyKey)) {
    throw new Error("SWF_READONLY_KEY must differ from SWF_KEY");
  }
}

export function policyFromEnv(instance: { allowedHosts?: string[] } = {}, env: NodeJS.ProcessEnv = process.env): Policy {
  const fromEnv = (env.SWF_ALLOWED_HOSTS ?? "").split(",").map((host) => host.trim().toLowerCase()).filter(Boolean);
  const policy: Policy = {
    allowedHosts: [...fromEnv, ...(instance.allowedHosts ?? []).map((host) => host.toLowerCase())],
    key: env.SWF_KEY || undefined,
    readonlyKey: env.SWF_READONLY_KEY || undefined,
    trustProxy: env.SWF_TRUST_PROXY === "1",
    requireKey: env.SWF_REQUIRE_KEY === "1",
  };
  validatePolicy(policy);
  return policy;
}

/** `SWF_HOST`: the address the server binds. Unset binds every interface; set, it must be an IP literal or `localhost`. */
export function bindHostFromEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const value = env.SWF_HOST;
  if (value === undefined) return undefined;
  if (isIP(value) === 0 && value !== "localhost") throw new Error(`SWF_HOST must be an IP address or "localhost", got ${JSON.stringify(value)}`);
  return value;
}

const hostName = (hostHeader: string | undefined): string => {
  if (!hostHeader) return "";
  const lower = hostHeader.toLowerCase();
  if (lower.startsWith("[")) return lower.slice(0, lower.indexOf("]") + 1);
  return lower.split(":")[0]!;
};

export function hostAllowed(policy: Policy, hostHeader: string | undefined): boolean {
  const name = hostName(hostHeader);
  return LOOPBACK.has(name) || policy.allowedHosts.includes("*") || policy.allowedHosts.includes(name);
}

/** A browser sends Origin on WebSocket upgrades and cross-site requests. It must name this same host (or an allowed one). */
export function originAllowed(policy: Policy, origin: string | undefined, hostHeader: string | undefined): boolean {
  if (origin === undefined) return true; // not a browser page: curl, Prometheus, Alertmanager, the drills
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  return url.host.toLowerCase() === (hostHeader ?? "").toLowerCase() || (hostAllowed(policy, url.host) && hostName(url.host) === hostName(hostHeader));
}

export function cookieOf(request: IncomingMessage, name: string): string | undefined {
  for (const part of (request.headers.cookie ?? "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return decodeURIComponent(rest.join("="));
  }
  return undefined;
}

const bearerOf = (request: IncomingMessage): string | undefined =>
  /^Bearer (.+)$/.exec(request.headers.authorization ?? "")?.[1];

/** `Set-Cookie` attribute suffixes after the value (always HttpOnly, SameSite=Strict, Path=/). */
export function sessionCookieFlags(request: IncomingMessage, policy: Policy): string {
  const proto = request.headers["x-forwarded-proto"];
  const forwarded = (Array.isArray(proto) ? proto[0] : proto ?? "").split(",")[0]?.trim().toLowerCase();
  const secure = policy.trustProxy && forwarded === "https";
  return `HttpOnly; SameSite=Strict; Path=/${secure ? "; Secure" : ""}`;
}

export function authRole(policy: Policy, request: IncomingMessage): AuthRole {
  if (!policy.key && !policy.readonlyKey) return "admin";
  const bearer = bearerOf(request);
  const cookie = cookieOf(request, "swf_key");
  if (policy.key && bearer !== undefined && same(bearer, policy.key)) return "admin";
  if (policy.key && cookie !== undefined && same(cookie, policy.key)) return "admin";
  if (policy.readonlyKey && bearer !== undefined && same(bearer, policy.readonlyKey)) return "readonly";
  return "none";
}

export type Verdict = { ok: true; role: AuthRole } | { ok: false; status: 401 | 403; message: string };

/** Host and Origin first. When `needsKey` is true and a key is configured, the caller must present a valid admin or read-only key. */
export function check(policy: Policy, request: IncomingMessage, needsKey = true): Verdict {
  if (!hostAllowed(policy, request.headers.host)) return { ok: false, status: 403, message: `host ${request.headers.host ?? "(none)"} is not allowed; set SWF_ALLOWED_HOSTS` };
  if (!originAllowed(policy, request.headers.origin, request.headers.host)) return { ok: false, status: 403, message: `origin ${request.headers.origin} is not this host` };
  const role = authRole(policy, request);
  if (needsKey && keysConfigured(policy) && role === "none") {
    return { ok: false, status: 401, message: "missing or wrong key (open /login, or send a Bearer header)" };
  }
  return { ok: true, role };
}

export function keysConfigured(policy: Policy): boolean {
  return Boolean(policy.key || policy.readonlyKey);
}