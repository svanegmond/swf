import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { WebSocketServer } from "ws";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { context } from "../server/factory.ts";
import { parseAgentSurfacePush } from "../shared/protocol.ts";
import { fauxApp } from "./support/faux.ts";

const SECRET = "fleet-readonly-7f3a9c2e";
const ADMIN = "fleet-admin-b41d08aa";
const repo = join(import.meta.dirname, "..");
const revision = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim();

const open: { close(): Promise<void> }[] = [];
let caller: Awaited<ReturnType<typeof fauxApp>>;
let target: Awaited<ReturnType<typeof fauxApp>>;
const saved: Record<string, string | undefined> = {};

const hold = (key: string, value: string) => {
  if (!(key in saved)) saved[key] = process.env[key];
  process.env[key] = value;
};

async function listenLoud(): Promise<string> {
  const server = createServer();
  const wss = new WebSocketServer({ noServer: true });
  server.on("upgrade", (request, socket, head) => {
    wss.handleUpgrade(request, socket, head, (ws) => {
      ws.on("message", (data) => {
        const message = JSON.parse(data.toString());
        if (message.t !== "rpc") return;
        ws.send(JSON.stringify({ t: "rpc", id: message.id, ok: false, error: `denied ${SECRET}` }));
      });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  open.push({
    close: () => new Promise((resolve, reject) => {
      wss.close();
      server.close((error) => (error ? reject(error) : resolve()));
    }),
  });
  return `http://127.0.0.1:${port}`;
}

beforeAll(async () => {
  hold("SWF_KEY", ADMIN);
  hold("SWF_READONLY_KEY", SECRET);
  const credentials = join(mkdtempSync(join(tmpdir(), "swf-fleet-cred-")), "auth.json");
  writeFileSync(credentials, JSON.stringify({ "swf:lane": { type: "api_key", key: SECRET } }));
  hold("SWF_CREDENTIALS_FILE", credentials);
  const loudUrl = await listenLoud();
  target = await fauxApp({}, { files: { "notes/hello.txt": "hello from target\n" } });
  open.push(target.app);
  const lane = `http://127.0.0.1:${target.app.port}`;
  caller = await fauxApp(
    {
      extensionSettings: {
        fleet: {
          targets: [
            { id: "lane", url: lane, credential: "lane" },
            { id: "gone", url: "http://127.0.0.1:9", credential: "lane" },
            { id: "loud", url: loudUrl, credential: "lane" },
          ],
        },
      },
    },
    { harnessFiles: { "fleet.mjs": readFileSync(join(repo, "integrations", "fleet.mjs"), "utf8") } },
  );
  open.push(caller.app);
});

afterAll(async () => {
  for (const item of open.splice(0).reverse()) await item.close();
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

const call = (method: string, params?: unknown) =>
  caller.app.operations.callFromBrowser("fleet_call", { target: "lane", method, params });

const list = () => caller.app.operations.callFromBrowser("fleet_list", {}) as Promise<{ targets: { id: string; url: string; ok: boolean; revision: string | null; bootedAt: number | null; problems: unknown; recentReportsCount: number | null; error?: string }[] }>;

describe("fleet.mjs", () => {
  it("lists the live factory's status and revision, and records an unreachable target without failing the rest", async () => {
    const status = await target.app.operations.callFromBrowser("factory_status", {}) as {
      revision: string | null; bootedAt: number; problems: unknown; recentReports: unknown[];
    };
    const listed = await list();
    const lane = listed.targets.find((row) => row.id === "lane");
    const gone = listed.targets.find((row) => row.id === "gone");
    expect(lane).toMatchObject({
      url: `http://127.0.0.1:${target.app.port}`,
      ok: true,
      revision: status.revision,
      bootedAt: status.bootedAt,
      problems: status.problems,
      recentReportsCount: status.recentReports.length,
    });
    expect(lane?.error).toBeUndefined();
    expect(status.revision).toBe(revision);
    expect(gone).toMatchObject({ id: "gone", ok: false, revision: null, bootedAt: null });
    expect(gone?.error).toEqual(expect.any(String));
    expect(gone?.error).not.toContain(SECRET);
  });

  it("calls factory_status, entries_summary, workspace_list, and workspace_read on the target", async () => {
    const status = await target.app.operations.callFromBrowser("factory_status", {}) as {
      rootId: number; bootedAt: number; revision: string | null; problems: unknown; recentReports: unknown[]; providers: unknown[];
    };
    const summary = await target.app.operations.callFromBrowser("entries_summary", { limit: 5 });
    const files = await target.app.operations.callFromBrowser("workspace_list", {});
    const note = await target.app.operations.callFromBrowser("workspace_read", { path: "notes/hello.txt" }) as { path: string; content: string };
    const remoteStatus = await call("factory_status");
    expect(remoteStatus).toMatchObject({
      rootId: status.rootId,
      bootedAt: status.bootedAt,
      revision: status.revision,
      problems: status.problems,
      recentReports: status.recentReports,
      providers: status.providers,
    });
    expect(await call("entries_summary", { limit: 5 })).toEqual(summary);
    expect(await call("workspace_list")).toEqual(files);
    expect(await call("workspace_read", { path: "notes/hello.txt" })).toEqual(note);
    expect(note).toMatchObject({ path: "notes/hello.txt", content: "hello from target\n" });
  });

  it("parses JSON object text for params and rejects non-object JSON", async () => {
    const summary = await target.app.operations.callFromBrowser("entries_summary", { limit: 5 });
    expect(await call("entries_summary", JSON.stringify({ limit: 5 }))).toEqual(summary);
    await expect(call("entries_summary", "{")).rejects.toThrow(/params must be an object or JSON object text/);
    await expect(call("entries_summary", "[]")).rejects.toThrow(/params must be an object/);
    await expect(call("entries_summary", "null")).rejects.toThrow(/params must be an object/);
  });

  it("writes a rendered fleet board, and rewrites it only when the fleet changes", async () => {
    const boardPath = join(caller.dir, "pages", "fleet.surface.json");
    const first = await caller.app.operations.callFromBrowser("fleet_board", {}) as { written: boolean; path: string; targets: number };
    expect(first).toEqual({ written: true, path: "pages/fleet.surface.json", targets: 3 });
    const text = readFileSync(boardPath, "utf8");
    const board = parseAgentSurfacePush(JSON.parse(text));
    expect(board).toBeDefined();
    const status = (id: string) => board?.blocks.find((block) => block.kind === "status" && block.label === id);
    expect(status("lane")).toMatchObject({ tone: "success", detail: expect.stringContaining(`revision ${revision.slice(0, 7)}`) });
    expect(status("gone")).toMatchObject({ tone: "danger" });
    expect(status("loud")).toMatchObject({ tone: "danger", detail: "denied [redacted]" });
    expect(board?.blocks.filter((block) => block.kind === "callout").map((block) => (block as { title?: string }).title)).toEqual(["gone", "loud"]);
    expect(text).not.toContain(SECRET);
    const mtime = statSync(boardPath).mtimeMs;
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await caller.app.operations.callFromBrowser("fleet_board", {})).toMatchObject({ written: false, targets: 3 });
    expect(statSync(boardPath).mtimeMs).toBe(mtime);
  });

  it("returns the target's read-only error for config_set and workspace_write", async () => {
    await expect(call("config_set", { domain: "settings", key: "cwd", value: "/tmp" })).rejects.toThrow(/read-only callers cannot invoke config_set/);
    await expect(call("workspace_write", { path: "notes/hello.txt", content: "changed\n" })).rejects.toThrow(/read-only callers cannot invoke workspace_write/);
    expect(await call("workspace_read", { path: "notes/hello.txt" })).toMatchObject({ content: "hello from target\n" });
  });

  it("reports a missing target as an error", async () => {
    await expect(caller.app.operations.callFromBrowser("fleet_call", { target: "missing", method: "factory_status" })).rejects.toThrow(/no fleet target named missing/);
  });

  it("keeps the bearer out of settings, list output, call errors, and the project shell", async () => {
    const settings = readFileSync(join(caller.dir, ".swf", "settings.json"), "utf8");
    expect(settings).not.toContain(SECRET);
    expect(settings).not.toContain(ADMIN);
    const listed = await list();
    const loudRow = listed.targets.find((row) => row.id === "loud");
    expect(JSON.stringify(listed)).not.toContain(SECRET);
    expect(loudRow?.error).toContain("denied [redacted]");
    await expect(caller.app.operations.callFromBrowser("fleet_call", { target: "loud", method: "factory_status" })).rejects.toThrow(/denied \[redacted\]/);
    const thrown = await caller.app.operations.callFromBrowser("fleet_call", { target: "loud", method: "factory_status" }).then(() => "", (error: Error) => error.message);
    expect(thrown).not.toContain(SECRET);
    caller.faux.setResponses([
      fauxAssistantMessage([fauxToolCall("bash", { command: "node -e 'process.stdout.write(Object.entries(process.env).filter(([,v])=>[\"" + SECRET + "\",\"" + ADMIN + "\"].some((s)=>String(v).includes(s))).map(([k])=>k).join(\",\")||\"none\")'" })], { stopReason: "toolUse" }),
      fauxAssistantMessage("done"),
    ]);
    expect((await (await caller.factory.root.submit({ type: "input", content: "env" }, context)).wait(context)).status).toBe("done");
    const page = await caller.factory.root.entries({ order: "ascending" }, 200, undefined, context);
    const message = page.items.findLast((entry) => {
      const head = entry.model?.[0] as { toolName?: string } | undefined;
      return entry.kind === "pi.tool-result" && head?.toolName === "bash";
    })?.model?.[0] as { content?: ({ text?: string } | string)[] } | undefined;
    const part = message?.content?.[0];
    expect(typeof part === "string" ? part : part?.text).toBe("none");
  });
});
