import { execFile } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../server/config.ts";
import { context } from "../server/factory.ts";
import { composeServices } from "./support/compose-config.ts";
import { DAEMON_DOWN, withFakeDocker } from "./support/fake-docker.ts";
import { fauxApp } from "./support/faux.ts";

const repo = join(import.meta.dirname, "..");

type BrowserOperation = { name: string; run: (args: { url: string }) => Promise<string> };
type BrowserModule = {
  formatSnapshot: (url: string, html: string) => string;
  composeFile: (env?: NodeJS.ProcessEnv) => string;
  default: (sdk: {
    defineExtension: (extension: { name: string }) => unknown;
    schema: { str: (spec?: unknown) => unknown };
    host: { env: NodeJS.ProcessEnv; operation: (row: BrowserOperation) => void };
    workspace: string;
  }) => unknown;
};

const browser = (await import(pathToFileURL(join(repo, "integrations", "browser-use.mjs")).href)) as BrowserModule;

function dockerState(): Promise<"ok" | "unavailable"> {
  return new Promise((resolve) => {
    execFile("docker", ["info"], { timeout: 8_000 }, (error) => resolve(error ? "unavailable" : "ok"));
  });
}

const state = await dockerState();
const open: { close(): Promise<void> }[] = [];
const servers: Server[] = [];
const leftovers: { env: NodeJS.ProcessEnv; file: string; workspace: string }[] = [];

afterEach(async () => {
  delete process.env.SWF_CONTAINER_PROJECT;
  delete process.env.SWF_CONTAINER_COMPOSE;
  for (const item of open.splice(0)) await item.close();
  for (const server of servers.splice(0)) server.close();
  const leftover = leftovers.pop();
  if (!leftover) return;
  await compose(["down", "--remove-orphans"], leftover.env, leftover.file).catch(() => undefined);
  rmSync(leftover.workspace, { recursive: true, force: true });
});

function runOperation(env: NodeJS.ProcessEnv, workspace: string, url: string): Promise<string> {
  const rows: BrowserOperation[] = [];
  browser.default({ defineExtension: (extension) => extension, schema: { str: (spec) => spec }, host: { env, operation: (row) => void rows.push(row) }, workspace });
  const [row] = rows;
  if (row?.name !== "browser_open") throw new Error("browser_open is missing");
  return row.run({ url });
}

function compose(args: string[], env: NodeJS.ProcessEnv, file: string): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(
      "docker",
      ["compose", "-f", file, "-p", env.SWF_CONTAINER_PROJECT ?? "", ...args],
      { env, cwd: dirname(file), timeout: 300_000, maxBuffer: 10_000_000 },
      (error, stdout, stderr) => {
        if (error) reject(new Error(String(stderr || stdout || error.message)));
        else resolve();
      },
    );
  });
}

const harnessFiles = () => ({
  "_container.mjs": readFileSync(join(repo, "integrations", "_container.mjs"), "utf8"),
  "browser-use.mjs": readFileSync(join(repo, "integrations", "browser-use.mjs"), "utf8"),
});
const call = (url: string) => fauxAssistantMessage([fauxToolCall("browser_open", { url })], { stopReason: "toolUse" });

const lastResult = async (factory: { root: { entries: Function } }) => {
  const page = await factory.root.entries({ order: "ascending" }, 200, undefined, context);
  const results = page.items.filter((entry: { kind: string; model: { toolName: string }[] }) => entry.kind === "pi.tool-result" && entry.model[0].toolName === "browser_open");
  return results.at(-1)?.model[0] as { isError: boolean; content: { text: string }[] } | undefined;
};

describe("browser_open", () => {
  it("ships off by default", () => {
    expect(DEFAULT_SETTINGS.extensions["browser-use"]).toBe(false);
  });

  it("the side container reaches the host and has a writable, bounded /tmp", () => {
    const service = composeServices().dev!;
    expect(service.extra_hosts).toContain("host.docker.internal:host-gateway");
    expect(service.tmpfs).toContain("/tmp:mode=1777,size=256m");
  });

  it("returns a title and text snapshot", () => {
    expect(browser.formatSnapshot("https://example.com/", "<title>Hi there</title><style>x{}</style><p>Hello</p><script>nope</script>")).toBe(
      "url: https://example.com/\ntitle: Hi there\nHello",
    );
  });

  it("rejects a non-http URL before Docker", async () => {
    await expect(runOperation({ ...process.env }, repo, "file:///etc/passwd")).rejects.toThrow(/^URL must be http or https$/);
  });

  it("ships switched off until the card is enabled", async () => {
    const { app } = await fauxApp({}, { harnessFiles: harnessFiles() });
    open.push(app);
    const listing = (await app.operations.callFromBrowser("harness_list", {})) as { extensions: { name: string; enabled: boolean }[] };
    expect(listing.extensions.find((entry) => entry.name === "browser-use")).toMatchObject({ enabled: false });
  });

  it.each(Object.entries(DAEMON_DOWN))("reports that Docker is unavailable when the CLI says it as %s does", async (_generation, stderr) => {
    await withFakeDocker(stderr, (env) => expect(runOperation(env, repo, "https://example.com/")).rejects.toThrow(/Docker is not available/));
  });

  // Opt-in live drill: needs a working local Docker daemon. Default CI has none; offline cases above cover the suite.
  it.skipIf(state !== "ok")("live Docker drill: returns a snapshot", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "swf-browser-"));
    const marker = `swf-browser-${process.pid}-${Date.now()}`;
    const project = `swfbrowse${process.pid}`;
    const file = browser.composeFile({});
    const env: NodeJS.ProcessEnv = { ...process.env, SWF_ROOT: workspace, SWF_CONTAINER_PROJECT: project, SWF_CONTAINER_COMPOSE: file };
    process.env.SWF_CONTAINER_PROJECT = project;
    process.env.SWF_CONTAINER_COMPOSE = file;
    leftovers.push({ env, file, workspace });
    const page = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><title>${marker}</title><p>${marker}</p>`);
    });
    servers.push(page);
    await new Promise<void>((resolve) => page.listen(0, "0.0.0.0", () => resolve()));
    const port = (page.address() as { port: number }).port;
    const { app, faux, factory } = await fauxApp(
      { extensions: { ...DEFAULT_SETTINGS.extensions, "browser-use": true } },
      { dir: workspace, harnessFiles: harnessFiles() },
    );
    open.push(app);
    await compose(["up", "-d", "--build"], env, file);
    faux.setResponses([call(`http://host.docker.internal:${port}/`), fauxAssistantMessage("saw it")]);
    const submission = await factory.root.submit({ type: "input", content: "open the marker" }, context);
    expect((await submission.wait(context)).status).toBe("done");
    const result = (await lastResult(factory))!;
    expect(result.isError).toBe(false);
    expect(result.content[0]!.text).toContain(`title: ${marker}`);
    expect(result.content[0]!.text).toContain(marker);
  }, 300_000);
});
