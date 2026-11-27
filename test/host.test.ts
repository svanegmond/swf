import { execFile, spawnSync } from "node:child_process";
import { networkInterfaces } from "node:os";
import { promisify } from "node:util";
import { request } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { context } from "../server/factory.ts";
import { bindHostFromEnv, hostAllowed, originAllowed, policyFromEnv } from "../server/security.ts";
import { fauxApp } from "./support/faux.ts";
import { TestClient } from "./support/wsclient.ts";

const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
  delete process.env.SWF_KEY;
  delete process.env.SWF_READONLY_KEY;
  delete process.env.SWF_TRUST_PROXY;
  delete process.env.SWF_REQUIRE_KEY;
  delete process.env.SWF_ALLOWED_HOSTS;
});

describe("security policy", () => {
  it("rejects identical admin and read-only keys and empty SWF_KEY when SWF_REQUIRE_KEY is set", () => {
    expect(() => policyFromEnv({}, { SWF_KEY: "same", SWF_READONLY_KEY: "same" } as never)).toThrow(/SWF_READONLY_KEY/);
    expect(() => policyFromEnv({}, { SWF_REQUIRE_KEY: "1" } as never)).toThrow(/SWF_REQUIRE_KEY/);
    const policy = policyFromEnv({}, { SWF_KEY: "admin", SWF_REQUIRE_KEY: "1" } as never);
    expect(policy.requireKey).toBe(true);
  });

  it("accepts loopback and listed hosts only", () => {
    const policy = policyFromEnv({}, { SWF_ALLOWED_HOSTS: "swf.hotblack.gg.home" } as never);
    expect(hostAllowed(policy, "localhost:4900")).toBe(true);
    expect(hostAllowed(policy, "127.0.0.1:1")).toBe(true);
    expect(hostAllowed(policy, "[::1]:4900")).toBe(true);
    expect(hostAllowed(policy, "swf.hotblack.gg.home")).toBe(true);
    expect(hostAllowed(policy, "evil.example")).toBe(false);
    expect(hostAllowed(policy, undefined)).toBe(false);
  });
  it("an Origin must name this host", () => {
    const policy = policyFromEnv({}, {} as never);
    expect(originAllowed(policy, undefined, "localhost:4900")).toBe(true);
    expect(originAllowed(policy, "http://localhost:4900", "localhost:4900")).toBe(true);
    expect(originAllowed(policy, "http://evil.example", "localhost:4900")).toBe(false);
    expect(originAllowed(policy, "null", "localhost:4900")).toBe(false);
  });
});

describe("http and websocket guards", () => {
  const get = (port: number, path: string, headers: Record<string, string> = {}) => fetch(`http://127.0.0.1:${port}${path}`, { headers, redirect: "manual" });
  it("refuses a foreign Host and a foreign Origin on the websocket", async () => {
    const { app } = await fauxApp();
    open.push(app);
    expect((await get(app.port, "/api/health")).status).toBe(200);
    const withHost = (host: string) =>
      new Promise<number>((resolve) => {
        const req = request({ host: "127.0.0.1", port: app.port, path: "/api/health", headers: { Host: host } }, (res) => (res.resume(), resolve(res.statusCode ?? 0)));
        req.end();
      });
    expect(await withHost("evil.example")).toBe(403);
    expect(await withHost(`localhost:${app.port}`)).toBe(200);
    const attempt = (origin?: string) =>
      new Promise<string>((resolve) => {
        const ws = new WebSocket(`ws://127.0.0.1:${app.port}/ws`, origin ? { headers: { Origin: origin } } : {});
        ws.on("open", () => (ws.close(), resolve("open")));
        ws.on("unexpected-response", (_req, res) => resolve(String(res.statusCode)));
        ws.on("error", () => resolve("error"));
      });
    expect(await attempt()).toBe("open");
    expect(await attempt(`http://127.0.0.1:${app.port}`)).toBe("open");
    expect(await attempt("http://evil.example")).toBe("403");
  });
  it("with SWF_READONLY_KEY: bearer reads metrics and read RPCs but not submit or write RPCs", async () => {
    process.env.SWF_KEY = "admin";
    process.env.SWF_READONLY_KEY = "read";
    const hook = `export default (sdk) => {
      sdk.host.route("POST", "/x/hook", () => ({ status: 201 }));
      return { name: "hook", extension: sdk.defineExtension({ name: "hook" }) };
    };`;
    const { app, factory } = await fauxApp({}, { harnessFiles: { "hook.mjs": hook } });
    open.push(app);
    const auth = { Authorization: "Bearer read" };
    expect((await get(app.port, "/metrics", auth)).status).toBe(200);
    expect((await fetch(`http://127.0.0.1:${app.port}/x/hook`, { method: "POST", headers: auth, body: "{}" })).status).toBe(403);
    expect((await get(app.port, "/", auth)).status).toBe(403);
    const client = new TestClient(`ws://127.0.0.1:${app.port}/ws`, auth);
    await client.connect();
    expect(await client.rpc("factory_status", {})).toMatchObject({ rootId: factory.root.id });
    await expect(client.rpc("config_set", { domain: "settings", key: "team.members.research", value: { name: "Research", role: "Research" } })).rejects.toThrow(/read-only callers cannot invoke config_set/);
    client.send({ t: "submit", content: "hi" });
    await client.until(() => client.pushes.some((push) => push.topic === "error"));
    client.close();
    const admin = new TestClient(`ws://127.0.0.1:${app.port}/ws`, { Authorization: "Bearer admin" });
    await admin.connect();
    await expect(admin.rpc("config_set", { domain: "settings", key: "team.members.research", value: { name: "Research", role: "Research" } })).resolves.toMatchObject({ ok: true });
    admin.close();
  });

  it("with SWF_TRUST_PROXY sets Secure on login cookies behind X-Forwarded-Proto: https", async () => {
    process.env.SWF_KEY = "s3cret";
    process.env.SWF_TRUST_PROXY = "1";
    const { app } = await fauxApp();
    open.push(app);
    const signedIn = await fetch(`http://127.0.0.1:${app.port}/login`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-proto": "https" },
      body: new URLSearchParams({ key: "s3cret" }),
      redirect: "manual",
    });
    expect(signedIn.headers.get("set-cookie")).toContain("; Secure");
  });

  it("with SWF_KEY: bearer or cookie opens everything but the health probe", async () => {
    process.env.SWF_KEY = "s3cret";
    const { app } = await fauxApp();
    open.push(app);
    expect((await get(app.port, "/api/health")).status).toBe(200);
    expect((await get(app.port, "/metrics")).status).toBe(401);
    expect((await get(app.port, "/metrics", { Authorization: "Bearer wrong" })).status).toBe(401);
    expect((await get(app.port, "/metrics", { Authorization: "Bearer s3cret" })).status).toBe(200);
    const bootstrap = await get(app.port, "/login?key=s3cret");
    expect(bootstrap.status).toBe(302);
    const cookie = bootstrap.headers.get("set-cookie")!.split(";")[0]!;
    expect((await get(app.port, "/metrics", { Cookie: cookie })).status).toBe(200);
    const unauth = await get(app.port, "/");
    expect(unauth.status).toBe(302);
    expect(unauth.headers.get("location")).toBe("/login");
    expect((await get(app.port, "/", { Authorization: "Bearer wrong" })).status).toBe(401);
    expect((await get(app.port, "/login")).status).toBe(200);
    const signedIn = await fetch(`http://127.0.0.1:${app.port}/login`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ key: "s3cret" }),
      redirect: "manual",
    });
    expect(signedIn.status).toBe(303);
    const loginCookie = signedIn.headers.get("set-cookie")!.split(";")[0]!;
    expect((await get(app.port, "/", { Cookie: loginCookie })).status).toBe(200);
  });
});

describe("host seam for harness_engineering modules", () => {
  const module = `export default (sdk) => {
    const host = sdk.host;
    host.route("POST", "/x/echo", (req) => ({ status: 201, body: { got: req.json() } }));
    host.operation({ name: "echo_ping", description: "Echo a number.", args: { n: sdk.schema.opt(sdk.schema.num()) }, run: (args, task) => ({ pong: args.n ?? 0, agent: task !== undefined }) });
    return { name: "echo", extension: sdk.defineExtension({ name: "echo" }) };
  };`;
  it("a module can register a route and an operation", async () => {
    const { app, faux, factory } = await fauxApp({}, { harnessFiles: { "echo.mjs": module } });
    open.push(app);
    const posted = await fetch(`http://127.0.0.1:${app.port}/x/echo`, { method: "POST", body: JSON.stringify({ a: 1 }) });
    expect(posted.status).toBe(201);
    expect(await posted.json()).toEqual({ got: { a: 1 } });
    const metrics = await (await get(app.port, "/metrics")).text();
    expect(metrics).toContain("swf_up 1");
    expect(metrics).toContain("swf_tasks_blocked 0");
    expect(metrics).toMatch(/swf_tasks\{kind="swf.cron",status="[a-z]+"\} 1/);
    expect((await get(app.port, "/x/missing")).status).toBe(404);

    const client = new TestClient(`ws://127.0.0.1:${app.port}/ws`);
    await client.connect();
    expect(await client.rpc("echo_ping", { n: 3 })).toEqual({ pong: 3, agent: false });
    await expect(client.rpc("echo_ping", { n: "three" })).rejects.toThrow(/^echo_ping: n: /);
    client.close();
    expect(app.operations.rows()).toContainEqual({ name: "echo_ping", extension: "echo", access: "write" });
    faux.setResponses([fauxAssistantMessage([fauxToolCall("echo_ping", { n: 4 })], { stopReason: "toolUse" }), fauxAssistantMessage("done")]);
    await (await factory.root.submit({ type: "input", content: "ping" }, context)).wait(context);
    const results = (await factory.root.entries({ order: "ascending" }, 100, undefined, context)).items.filter((entry) => entry.kind === "pi.tool-result");
    expect(JSON.parse((results[0]!.model![0] as { content: { text: string }[] }).content[0]!.text)).toEqual({ pong: 4, agent: true });
  });
  it("routes must live under /x/", async () => {
    const bad = `export default (sdk) => { sdk.host.route("GET", "/api/health", () => ({})); return { name: "bad", extension: sdk.defineExtension({ name: "bad" }) }; };`;
    const { app } = await fauxApp({}, { harnessFiles: { "bad.mjs": bad } });
    open.push(app);
    const listing = (await app.operations.callFromBrowser("harness_list", {})) as { errors: { file: string; message: string }[] };
    expect(listing.errors[0]).toMatchObject({ file: "bad.mjs" });
    expect(listing.errors[0]!.message).toMatch(/under \/x\//);
  });
  it("with SWF_KEY, a /x/ handler runs only after the key and Origin checks pass", async () => {
    process.env.SWF_KEY = "s3cret";
    const counted = `export default (sdk) => {
      sdk.host.route("POST", "/x/hook", () => { globalThis.xHookRuns = (globalThis.xHookRuns ?? 0) + 1; return { status: 201 }; });
      return { name: "hook", extension: sdk.defineExtension({ name: "hook" }) };
    };`;
    const { app } = await fauxApp({}, { harnessFiles: { "hook.mjs": counted } });
    open.push(app);
    const runs = () => (globalThis as { xHookRuns?: number }).xHookRuns ?? 0;
    const post = (headers: Record<string, string>) => fetch(`http://127.0.0.1:${app.port}/x/hook`, { method: "POST", headers, body: "{}" });
    expect((await post({})).status).toBe(401);
    expect((await post({ Authorization: "Bearer wrong" })).status).toBe(401);
    expect((await post({ Authorization: "Bearer s3cret", Origin: "http://evil.example" })).status).toBe(403);
    expect(runs()).toBe(0);
    expect((await post({ Authorization: "Bearer s3cret" })).status).toBe(201);
    expect(runs()).toBe(1);
  });
  function get(port: number, path: string) {
    return fetch(`http://127.0.0.1:${port}${path}`);
  }
});

describe("SWF_HOST bind address", () => {
  const otherAddress = Object.values(networkInterfaces()).flat().find((a) => a && a.family === "IPv4" && !a.internal)?.address;
  // The test network guard refuses non-loopback connects in this process, so probe from a plain child: HTTP status, or "refused".
  const probe = async (address: string, port: number): Promise<string> => {
    const script = `fetch("http://${address}:${port}/api/health",{signal:AbortSignal.timeout(2000)}).then((r)=>console.log(r.status),()=>console.log("refused"))`;
    return (await promisify(execFile)(process.execPath, ["-e", script])).stdout.trim();
  };

  it("accepts a loopback address or localhost and rejects anything else", () => {
    expect(bindHostFromEnv({})).toBeUndefined();
    expect(bindHostFromEnv({ SWF_HOST: "127.0.0.1" })).toBe("127.0.0.1");
    expect(bindHostFromEnv({ SWF_HOST: "::1" })).toBe("::1");
    expect(bindHostFromEnv({ SWF_HOST: "localhost" })).toBe("localhost");
    for (const bad of ["", "swf.example", "10.0.0.256", "0.0.0.0/0"]) expect(() => bindHostFromEnv({ SWF_HOST: bad })).toThrow(/SWF_HOST/);
  });

  it("a garbage SWF_HOST stops the real boot with an error naming it", () => {
    const run = spawnSync(process.execPath, ["server/index.ts"], { env: { ...process.env, SWF_HOST: "not-an-address" }, encoding: "utf8", timeout: 20_000 });
    expect(run.status).not.toBe(0);
    expect(run.stderr).toContain("SWF_HOST");
  });

  it("bound to 127.0.0.1 answers on loopback and refuses the machine's other address", async (ctx) => {
    if (!otherAddress) ctx.skip("no non-loopback IPv4 address on this machine to prove the refusal against");
    const { app } = await fauxApp({}, { host: "127.0.0.1" });
    open.push(app);
    expect(await probe("127.0.0.1", app.port)).toBe("200");
    expect(await probe(otherAddress!, app.port)).toBe("refused");
  });

  it("bound to a non-loopback address, the Host check still needs that name allowed", async (ctx) => {
    if (!otherAddress) ctx.skip("no non-loopback IPv4 address on this machine");
    const { app } = await fauxApp({}, { host: otherAddress });
    open.push(app);
    expect(await probe(otherAddress!, app.port)).toBe("403");
    process.env.SWF_ALLOWED_HOSTS = otherAddress!;
    const { app: allowed } = await fauxApp({}, { host: otherAddress });
    open.push(allowed);
    expect(await probe(otherAddress!, allowed.port)).toBe("200");
  });
});
