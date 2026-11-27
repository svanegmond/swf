import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { vi } from "vitest";
import { authenticate } from "../../egress/auth.mjs";
import { validate } from "../../egress/state.mjs";
import { authorize } from "../../egress/request.mjs";
import { routerRoutes } from "./router.ts";
import { METRICS_KEY, fixtureState } from "./egress-state.mjs";
import { TestClient } from "./wsclient.ts";
import { fauxApp } from "./faux.ts";

export const ROUTER_ORIGIN = "http://127.0.0.1:9999";
export const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
export const toolCall = (name: string, args: Parameters<typeof fauxToolCall>[1] = {}) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });

/** Grants for an egressor holding Google upstreams on a credential from the host-shaped fixture (default `google-laneway`): `google({ gmail: "read,send" })`. */
export function google(upstreams: Record<string, string>, credential = "google-laneway") {
  return Object.fromEntries(
    Object.entries(upstreams).map(([api, permissions]) => [`google-${api}`, { permissions: permissions.split(",").map((permission) => permission.trim()), credential }]),
  );
}

type Grants = Record<string, Record<string, { permissions: string[]; credential: string }>>;

export type Call = { upstreamId: string; method: string; path: string; body: string };
export type GoogleHandler = (call: Call) => Response | undefined;

/**
 * The router, faithfully: `GET /routes` answers from `routesFor()`, every other request is decided by `authorize()`
 * against a real `validate(state)`, exactly as `egress/server.mjs` would. `keys` maps each egressor id to its own
 * egressor key (the key the integration presents as a plain bearer token).
 */
export function routerStub(grants: Grants, keys: Record<string, string>, google: GoogleHandler) {
  // Every credential a grant names is one the host-shaped fixture holds; an unknown name fails here.
  const named = new Set(Object.values(grants).flatMap((held) => Object.values(held).map((grant) => grant.credential)));
  const fixture = fixtureState();
  const held = fixture.credentials as Record<string, unknown>;
  const state = validate({
    metricsKey: METRICS_KEY,
    googleClient: fixture.googleClient,
    egressors: Object.fromEntries(Object.entries(keys).map(([id, key]) => [id, { key }])),
    credentials: Object.fromEntries([...named].map((name) => {
      if (!held[name]) throw new Error(`routerStub: unknown credential ${name}`);
      return [name, held[name]];
    })),
    grants,
  });
  const calls: Call[] = [];
  const real = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    if (!url.startsWith(ROUTER_ORIGIN)) return real(input, init);
    const path = url.slice(ROUTER_ORIGIN.length);
    const headers = init.headers as Record<string, string> | undefined;
    const egressor = authenticate({ authorization: headers?.authorization }, state.egressors);
    if (!egressor) return new Response("Proxy Authentication Required", { status: 407 });
    if (path === "/routes" && (init.method ?? "GET") === "GET") return json({ egressor, routes: routerRoutes(state, egressor) });
    const method = init.method ?? "GET";
    const decision = authorize(state, egressor, method, path) as { kind: string; upstream?: { id: string }; path?: string };
    if (decision.kind === "bad") return new Response("Bad Request", { status: 400 });
    if (decision.kind !== "forward" || !decision.upstream || decision.path === undefined) return new Response("Forbidden", { status: 403 });
    const raw = init.body instanceof Uint8Array ? Buffer.from(init.body) : undefined;
    const body = raw ? raw.toString("latin1") : typeof init.body === "string" ? init.body : "";
    const call: Call = { upstreamId: decision.upstream.id, method, path: decision.path, body };
    calls.push(call);
    return google(call) ?? json({ error: { message: `unscripted ${decision.upstream.id} ${method} ${decision.path}` } }, 404);
  });
  return { calls, state };
}

/** A factory with the named integrations (and the shared Google helper) copied in, talking to `routerStub` as `egressor` with `key`. */
export async function googleApp(open: { close(): Promise<void> }[], egressor: string, key: string, ...names: string[]) {
  vi.stubEnv("SWF_EGRESS_URL", ROUTER_ORIGIN);
  vi.stubEnv("SWF_EGRESS_KEY", key);
  const here = join(import.meta.dirname, "..", "..", "integrations");
  const files = Object.fromEntries(["_google", ...names].map((name) => [`${name}.mjs`, readFileSync(join(here, `${name}.mjs`), "utf8")]));
  const { app, faux, paths } = await fauxApp({}, { harnessFiles: files });
  open.push(app);
  const client = new TestClient(`ws://127.0.0.1:${app.port}/ws`);
  await client.connect();
  open.push({ close: async () => client.close() });
  client.watch();
  await client.until(() => client.root !== undefined, 10_000, "root watched");
  const results = () => client.root!.entries.filter((entry) => entry.kind === "pi.tool-result").map((entry) => entry.model![0].content.map((part: { text: string }) => part.text).join(""));
  /** One human message and the scripted replies it triggers, run to the end. */
  const say = async (content: string, ...replies: ReturnType<typeof toolCall>[]) => {
    const before = faux.state.callCount;
    const resultsBefore = results().length;
    faux.setResponses([...replies, fauxAssistantMessage("done")]);
    client.send({ t: "submit", content });
    await client.until(() => faux.state.callCount === before + replies.length + 1 && client.idle && results().length === resultsBefore + replies.length, 15_000, `answered: ${content.slice(0, 30)}`);
  };
  return { app, faux, paths, client, say, results, egressor, key };
}
