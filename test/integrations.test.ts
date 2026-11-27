import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { afterEach, describe, expect, it, vi } from "vitest";
import { context } from "../server/factory.ts";
import { fauxApp } from "./support/faux.ts";

const open: { close(): Promise<void> }[] = [];
const servers: Server[] = [];
const ENV = ["GBRAIN_MCP_URL", "PROMETHEUS_URL", "SWF_RECEIPT_URL", "SWF_RECEIPT_BACKOFF_MS", "SWF_AUDIT_DIR"];
afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
  for (const server of servers.splice(0)) server.close();
  for (const key of ENV) delete process.env[key];
});

const here = join(import.meta.dirname, "..", "integrations");
const helpers = () =>
  Object.fromEntries(
    readdirSync(here)
      .filter((file) => file.startsWith("_") && file.endsWith(".mjs"))
      .map((file) => [file, readFileSync(join(here, file), "utf8")]),
  );
const integ = (...names: string[]) => Object.fromEntries([...Object.entries(helpers()), ...names.map((name) => [`${name}.mjs`, readFileSync(join(here, `${name}.mjs`), "utf8")])]);
const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });

async function listen(handler: (req: IncomingMessage, res: ServerResponse, body: string) => void): Promise<string> {
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => handler(req, res, body));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}

const lastResult = async (factory: { root: { entries: Function } }, tool: string) => {
  const page = await factory.root.entries({ order: "ascending" }, 200, undefined, context);
  const results = page.items.filter((e: any) => e.kind === "pi.tool-result" && e.model[0].toolName === tool);
  return results.at(-1)?.model[0] as { isError: boolean; content: { text: string }[] } | undefined;
};

describe("prometheus.mjs", () => {
  it("queries read-only: only GETs of the instant-query and alerts endpoints, each answered by its own data", async () => {
    const requests: { method: string | undefined; path: string; params: Record<string, string> }[] = [];
    const url = await listen((req, res) => {
      const { pathname, searchParams } = new URL(req.url!, "http://x");
      requests.push({ method: req.method, path: pathname, params: Object.fromEntries(searchParams) });
      const data = pathname === "/api/v1/query" ? { resultType: "vector", result: [{ metric: { __name__: "up" }, value: [1, "1"] }] } : pathname === "/api/v1/alerts" ? { alerts: [{ labels: { alertname: "DiskLow" }, state: "firing" }] } : undefined;
      if (!data) return void res.writeHead(404).end();
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ status: "success", data }));
    });
    process.env.PROMETHEUS_URL = url;
    const { app, faux, factory } = await fauxApp({}, { harnessFiles: integ("prometheus") });
    open.push(app);
    faux.setResponses([call("prom_query", { expr: "up", time: "1700000000" }), call("prom_alerts", {}), fauxAssistantMessage("done")]);
    await (await factory.root.submit({ type: "input", content: "q" }, context)).wait(context);
    expect((await lastResult(factory, "prom_query"))!.content[0]!.text).toContain('"resultType": "vector"');
    expect((await lastResult(factory, "prom_alerts"))!.content[0]!.text).toContain("DiskLow");
    expect(requests).toEqual([
      { method: "GET", path: "/api/v1/query", params: { query: "up", time: "1700000000" } },
      { method: "GET", path: "/api/v1/alerts", params: {} },
    ]);
  });
});

describe("alertmanager.mjs", () => {
  const alert = (status: string, fingerprint = "abc123") => ({ status, fingerprint, startsAt: "2026-11-02T10:00:00Z", endsAt: "2026-11-02T11:00:00Z", labels: { alertname: "DiskLow", severity: "warning", instance: "white" }, annotations: { summary: "free space below 15%" } });
  it("turns a firing alert into one run, however often it is delivered, and records resolution", async () => {
    const { app, faux, factory } = await fauxApp({}, { harnessFiles: integ("alertmanager") });
    open.push(app);
    faux.setResponses([fauxAssistantMessage("diagnosed")]);
    const post = (payload: unknown) => fetch(`http://127.0.0.1:${app.port}/x/alertmanager`, { method: "POST", body: JSON.stringify(payload) }).then((r) => r.json());
    expect(await post({ alerts: [alert("firing")] })).toEqual({ accepted: 1, received: 1 });
    await post({ alerts: [alert("firing")] });
    await post({ alerts: [alert("firing")] });
    await factory.harness.waitForIdle(context);
    await post({ alerts: [alert("resolved")] });
    const items = (await factory.root.entries({ order: "ascending" }, 100, undefined, context)).items;
    const firing = items.filter((e) => e.kind === "swf.alert");
    expect(firing).toHaveLength(1);
    expect(firing[0]!.data).toMatchObject({ alertname: "DiskLow", fingerprint: "abc123" });
    const text = JSON.stringify(firing[0]!.model);
    expect(text).toContain("ALERT FIRING: DiskLow (warning) on white");
    expect(text).toContain("Incidents/2026-11-02-DiskLow.md");
    expect(items.some((e) => e.kind === "swf.alert-resolved")).toBe(true);
    expect(faux.state.callCount).toBe(1);
  });
});

describe("receipts.mjs", () => {
  it("posts a summary with an idempotency key after a run that used tools, and retries a failing endpoint", async () => {
    const received: { key: string | undefined; body: any }[] = [];
    let failures = 2;
    const url = await listen((req, res, body) => {
      if (failures-- > 0) return void res.writeHead(500).end();
      received.push({ key: req.headers["idempotency-key"] as string | undefined, body: JSON.parse(body) });
      res.writeHead(200).end();
    });
    process.env.SWF_RECEIPT_URL = url;
    process.env.SWF_RECEIPT_BACKOFF_MS = "10";
    const { app, faux, factory } = await fauxApp({}, { harnessFiles: integ("receipts") });
    open.push(app);
    faux.setResponses([call("pages_create", { path: "r", content: "# R" }), fauxAssistantMessage("done"), fauxAssistantMessage("no tools used")]);
    await (await factory.root.submit({ type: "input", content: "make a page called R" }, context)).wait(context);
    await factory.harness.waitForIdle(context);
    await (await factory.root.submit({ type: "input", content: "just chat" }, context)).wait(context);
    await factory.harness.waitForIdle(context);
    expect(received).toHaveLength(1);
    expect(received[0]!.key).toMatch(/^receipt:\d+$/);
    expect(received[0]!.body).toMatchObject({ headline: "make a page called R", tools: { pages_create: 1 }, answer: "done" });
    const receipts = (await factory.root.entries({ order: "ascending" }, 100, undefined, context)).items.filter((e) => e.kind === "swf.receipt");
    expect(receipts.map((e) => e.data)).toEqual([expect.objectContaining({ ok: true, attempts: 3 })]);
  });
});

describe("audit.mjs", () => {
  it("writes one line per input, tool call and result", async () => {
    const dir = mkdtempSync(join(tmpdir(), "audit-"));
    process.env.SWF_AUDIT_DIR = dir;
    const { app, faux, factory } = await fauxApp({}, { harnessFiles: integ("audit") });
    open.push(app);
    faux.setResponses([call("pages_create", { path: "a", content: "# A" }), fauxAssistantMessage("ok")]);
    await (await factory.root.submit({ type: "input", content: "make page a" }, context)).wait(context);
    const read = () => (readdirSync(dir)[0] ? readFileSync(join(dir, readdirSync(dir)[0]!), "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line)) : []);
    await vi.waitFor(() => expect(read().some((l) => l.kind === "pi.tool-result" && l.tool === "pages_create")).toBe(true));
    const lines = read();
    expect(lines.some((l) => l.kind === "pi.user" && l.text.includes("make page a"))).toBe(true);
    expect(lines.some((l) => l.tool === "pages_create" && l.args.includes('"path":"a"'))).toBe(true);
    expect(lines.some((l) => l.kind === "pi.tool-result" && l.tool === "pages_create" && l.isError === false)).toBe(true);
  });
});
