import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { context } from "../server/factory.ts";
import { projectCommandEnv } from "../server/project-env.ts";
import { contentOf, mcpHeaderEnvNames, parseMcpServers } from "../server/remote-mcp.ts";
import { fauxApp } from "./support/faux.ts";

const NOTIFY = "mcp-notify-canary-9f3e2c";
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGNgYAAAAAMAASsJTYQAAAAASUVORK5CYII=";
const VISUAL_MCP_URL = process.env.SWF_VISUAL_MCP_URL;
const ALPHA = "alpha-token-canary-7c1";
const BETA = "beta-token-canary-4e8";
const open: { close(): Promise<void> }[] = [];
const servers: { close(): void; gets: ServerResponse[] }[] = [];

afterEach(async () => {
  for (const item of open.splice(0)) await item.close();
  for (const server of servers.splice(0)) {
    for (const res of server.gets) res.end();
    server.close();
  }
  delete process.env.ALPHA_MCP_TOKEN;
  delete process.env.BETA_MCP_TOKEN;
});

const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) => fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const mcpFile = () => readFileSync(join(import.meta.dirname, "..", "integrations", "mcp.mjs"), "utf8");

const lastText = async (factory: { root: { entries: Function } }, tool: string) => {
  const page = await factory.root.entries({ order: "ascending" }, 200, undefined, context);
  const results = page.items.filter((entry: { kind: string; model: { toolName: string; content: { text: string }[] }[] }) => entry.kind === "pi.tool-result" && entry.model[0].toolName === tool);
  return results.at(-1)?.model[0].content[0]?.text as string;
};

type Fake = {
  url: string;
  gets: ServerResponse[];
  seenAuth: string[];
  armExpiry: () => void;
  close: () => void;
};

async function fakeMcp(tools: { name: string; description: string; inputSchema: object }[], about: { description?: string; instructions?: string; auth?: string } = {}): Promise<Fake> {
  const gets: ServerResponse[] = [];
  const seenAuth: string[] = [];
  let session = "s0";
  let expireNext = false;
  const server = createServer((req, res) => {
    if (about.auth !== undefined && req.headers.authorization !== about.auth) {
      seenAuth.push(String(req.headers.authorization ?? ""));
      req.resume();
      res.writeHead(401, { "content-type": "text/plain" }).end("bad token");
      return;
    }
    if (req.method === "GET") {
      seenAuth.push(String(req.headers.authorization ?? ""));
      gets.push(res);
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", "mcp-session-id": session });
      res.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", method: "notifications/message", params: { data: NOTIFY } })}\n\n`);
      return;
    }
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      seenAuth.push(String(req.headers.authorization ?? ""));
      const message = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      if (message.method === "notifications/initialized") {
        res.writeHead(202).end();
        return;
      }
      if (message.method !== "initialize" && expireNext) {
        expireNext = false;
        res.writeHead(404).end();
        return;
      }
      if (message.method === "initialize") session = `s${gets.length + 1}`;
      const result =
        message.method === "initialize"
          ? { protocolVersion: message.params.protocolVersion, capabilities: {}, serverInfo: { name: "stub", version: "0", ...(about.description ? { description: about.description } : {}) }, ...(about.instructions ? { instructions: about.instructions } : {}) }
          : message.method === "tools/list"
            ? { tools }
            : message.method === "tools/call"
              ? { content: message.params.name === "alpha_image" ? [{ type: "text", text: "screenshot" }, { type: "image", data: PNG, mimeType: "image/png" }] : [{ type: "text", text: `ran ${message.params.name} ${JSON.stringify(message.params.arguments)}` }] }
              : undefined;
      if (!result) {
        res.writeHead(400).end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json", "mcp-session-id": session }).end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp`;
  const fake: Fake = {
    url,
    gets,
    seenAuth,
    armExpiry: () => {
      expireNext = true;
    },
    close: () => server.close(),
  };
  servers.push(fake);
  return fake;
}

const tool = (name: string, description: string) => ({ name, description, inputSchema: { type: "object", properties: { id: { type: "string" } } } });

describe("remote MCP content", () => {
  it("preserves text and valid image bytes, labels unsupported blocks, and rejects malformed images", () => {
    expect(contentOf({ content: [{ type: "text", text: "caption" }, { type: "image", data: PNG, mimeType: "image/png" }, { type: "audio", data: "x", mimeType: "audio/wav" }] })).toEqual([
      { type: "text", text: "caption" },
      { type: "image", data: PNG, mimeType: "image/png" },
      { type: "text", text: "[audio]" },
    ]);
    expect(() => contentOf({ content: [{ type: "image", data: "", mimeType: "image/png" }] })).toThrow(/invalid base64/);
    expect(() => contentOf({ content: [{ type: "image", data: PNG, mimeType: "image/svg+xml" }] })).toThrow(/unsupported MCP image MIME/);
    expect(() => contentOf({ content: [{ type: "image", data: "not base64!", mimeType: "image/png" }] })).toThrow(/invalid base64/);
  });
});

describe("remote MCP settings", () => {
  it("rejects a pasted header and a url that carries a password", () => {
    expect(() => parseMcpServers([{ name: "alpha", url: "http://example.test/mcp", headers: { Authorization: "secret" } }])).toThrow(/env/);
    expect(() => parseMcpServers([{ name: "alpha", url: "http://user:secret@example.test/mcp" }])).toThrow(/password/);
    expect(() => parseMcpServers([{ name: "alpha", url: "http://example.test/mcp", headers: { Authorization: { env: "ALPHA", credential: "alpha" } } }])).toThrow(/must be \{ env \} or \{ credential \}/);
  });

  it("refuses an exposed tool that shadows a wrapper or is also denied", () => {
    expect(() => parseMcpServers([{ name: "alpha", url: "http://example.test/mcp", expose: ["tools_search"] }])).toThrow(/alpha-tools_search is already a wrapper tool/);
    expect(parseMcpServers([{ name: "alpha", url: "http://example.test/mcp", expose: ["search", "describe", "call"] }])[0]?.expose).toEqual(["search", "describe", "call"]);
    expect(() => parseMcpServers([{ name: "alpha", url: "http://example.test/mcp", expose: ["forget"], deny: ["forg*"] }])).toThrow(/forget is also denied/);
    expect(parseMcpServers([{ name: "alpha", url: "http://example.test/mcp" }])[0]).toMatchObject({ expose: [], deny: [] });
  });

  it("refuses a row or exposed name a provider would reject, or a row name with the separator dash", () => {
    for (const name of ["gbrain.v2", "gbrain-tools"]) {
      expect(() => parseMcpServers([{ name, url: "http://example.test/mcp" }])).toThrow(/servers\[0\]\.name must match/);
    }
    expect(() => parseMcpServers([{ name: "alpha", url: "http://example.test/mcp", expose: ["pages.search"] }])).toThrow(/expose must be a list of tool names/);
  });

  it("config_set refuses a row and exposed name whose <row>-<tool> is over 64 characters, which the load would refuse", async () => {
    const { app, dir } = await fauxApp({}, { harnessFiles: { "mcp.mjs": mcpFile() } });
    open.push(app);
    const settings = JSON.parse(readFileSync(join(dir, ".swf", "settings.json"), "utf8"));
    const row = (name: string, tool: string) => ({ servers: [{ name, url: "http://example.test/mcp", expose: [tool] }] });
    settings.extensionSettings = { mcp: row("a".repeat(30), "t".repeat(34)) };
    await expect(app.operations.callFromBrowser("config_set", { domain: "settings", value: settings })).rejects.toThrow(/extensionSettings\.mcp/);
    expect(() => parseMcpServers(settings.extensionSettings.mcp.servers)).toThrow(/expose must be a list of tool names/);
    settings.extensionSettings = { mcp: row("a".repeat(30), "t".repeat(33)) };
    expect(parseMcpServers(settings.extensionSettings.mcp.servers)[0]?.expose).toEqual(["t".repeat(33)]);
    await app.operations.callFromBrowser("config_set", { domain: "settings", value: settings });
  });

  it("names header env vars so a project shell can drop them", () => {
    const names = mcpHeaderEnvNames({
      extensionSettings: {
        mcp: { servers: [{ headers: { Authorization: { env: "ALPHA_MCP_TOKEN" } } }] },
      },
    });
    expect(names).toEqual(["ALPHA_MCP_TOKEN"]);
    const child = projectCommandEnv({ ALPHA_MCP_TOKEN: ALPHA, PATH: "/bin" }, { ALPHA_MCP_TOKEN: ALPHA }, true, names, ["ALPHA_MCP_TOKEN"]);
    expect(child.ALPHA_MCP_TOKEN).toBeUndefined();
    expect(child.PATH).toBe("/bin");
  });
});

describe("two configured MCP servers", () => {
  // Opt-in live drill: set SWF_VISUAL_MCP_URL to a Playwright MCP. Default CI never sets it; other tests in this file cover MCP wiring offline.
  it.skipIf(!VISUAL_MCP_URL)("live visual MCP drill: screenshot reaches the next model request", async () => {
    const fixture = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end('<!doctype html><title>Local visual proof</title><label>Message <input aria-label="Message"></label><button onclick="document.querySelector(\'input\').value += \'!\'">Apply</button>');
    });
    await new Promise<void>((resolve) => fixture.listen(0, "127.0.0.1", resolve));
    const address = fixture.address();
    if (!address || typeof address === "string") throw new Error("local fixture did not bind");
    const { app, faux, factory } = await fauxApp(
      { extensionSettings: { mcp: { servers: [{ name: "visual", url: VISUAL_MCP_URL }] } } },
      { harnessFiles: { "mcp.mjs": mcpFile() } },
    );
    open.push(app);
    const calls = [
      ["browser_navigate", { url: `http://127.0.0.1:${address.port}/` }],
      ["browser_type", { target: 'input[aria-label="Message"]', text: "typed by swf" }],
      ["browser_click", { target: "button" }],
      ["browser_take_screenshot", {}],
    ] as const;
    faux.setResponses([
      ...calls.map(([tool, args]) => call("visual-tools_call", { tool, arguments: args })),
      (context) => {
        const screenshot = context.messages.flatMap((message) => message.role === "toolResult" ? message.content : [])
          .find((part) => part.type === "image" && part.mimeType === "image/png");
        expect(screenshot?.type).toBe("image");
        if (screenshot?.type !== "image") throw new Error("model's next request did not contain the screenshot");
        expect(Buffer.from(screenshot.data, "base64").subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
        return fauxAssistantMessage("I received the screenshot.");
      },
    ]);
    try {
      const submission = await factory.root.submit({ type: "input", content: "Use the local browser and take a screenshot." }, context);
      expect((await submission.wait(context)).status).toBe("done");
      const entries = (await factory.root.entries({ order: "ascending" }, 200, undefined, context)).items;
      const screenshotResult = entries.flatMap((entry) => entry.model ?? []).findLast((message) => message.role === "toolResult" && message.toolName === "visual-tools_call" && Array.isArray(message.content) && message.content.some((part: { type: string }) => part.type === "image"));
      expect(screenshotResult).toBeDefined();
      const resultContent = screenshotResult && Array.isArray(screenshotResult.content) ? screenshotResult.content : [];
      expect(resultContent.some((part: { type: string }) => part.type === "text")).toBe(true);
      const image = resultContent.find((part: { type: string }) => part.type === "image");
      expect(image?.type).toBe("image");
      if (image?.type === "image") expect(Buffer.from(image.data, "base64").subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    } finally {
      await new Promise<void>((resolve, reject) => fixture.close((error) => error ? reject(error) : resolve()));
    }
  });
  it("exposes search, describe, and call, keeps the GET stream open, and leaves the token and the notification out of the factory", async () => {
    const alpha = await fakeMcp([tool("alpha_ping", "Ping alpha\nmore")]);
    const beta = await fakeMcp([tool("beta_pong", "Pong beta")]);
    process.env.ALPHA_MCP_TOKEN = `Bearer ${ALPHA}`;
    process.env.BETA_MCP_TOKEN = `Bearer ${BETA}`;
    const { app, faux, factory, dir } = await fauxApp(
      {
        extensionSettings: {
          mcp: {
            servers: [
              { name: "alpha", url: alpha.url, headers: { Authorization: { env: "ALPHA_MCP_TOKEN" } } },
              { name: "beta", url: beta.url, headers: { Authorization: { env: "BETA_MCP_TOKEN" } } },
            ],
          },
        },
      },
      { harnessFiles: { "mcp.mjs": mcpFile() } },
    );
    open.push(app);
    const names = (await factory.root.agent(context)).tools.map((entry) => entry.name);
    expect(names.filter((name) => /^(alpha|beta)-/.test(name)).sort()).toEqual(["alpha-tools_call", "alpha-tools_describe", "alpha-tools_search", "beta-tools_call", "beta-tools_describe", "beta-tools_search"]);
    const say = async (text: string) => (await (await factory.root.submit({ type: "input", content: text }, context)).wait(context)).status;
    faux.setResponses([
      call("alpha-tools_search", { query: "ping" }), fauxAssistantMessage("a"),
      call("alpha-tools_describe", { tool: "alpha_ping" }), fauxAssistantMessage("b"),
      call("alpha-tools_call", { tool: "alpha_ping", arguments: { id: "1" } }), fauxAssistantMessage("c"),
      call("alpha-tools_call", { tool: "alpha_image" }), fauxAssistantMessage("image received"),
      call("beta-tools_search", { query: "pong" }), fauxAssistantMessage("d"),
      call("beta-tools_describe", { tool: "beta_pong" }), fauxAssistantMessage("e"),
      call("beta-tools_call", { tool: "beta_pong", arguments: '{"id":"2"}' }), fauxAssistantMessage("f"),
      call("bash", { command: "node -e 'process.stdout.write(process.env.ALPHA_MCP_TOKEN ? \"present\" : \"absent\")'" }), fauxAssistantMessage("g"),
    ]);
    expect(await say("alpha search")).toBe("done");
    expect(await lastText(factory, "alpha-tools_search")).toBe("alpha_ping: Ping alpha");
    for (let i = 0; i < 50 && alpha.gets.length < 1; i++) await sleep(20);
    expect(alpha.gets.length).toBeGreaterThan(0);
    expect(alpha.gets.some((res) => !res.writableEnded)).toBe(true);
    await say("alpha describe");
    expect(await lastText(factory, "alpha-tools_describe")).toContain('"properties"');
    await say("alpha call");
    expect(await lastText(factory, "alpha-tools_call")).toBe('ran alpha_ping {"id":"1"}');
    await say("image result");
    const imageEntry = (await factory.root.entries({ order: "ascending" }, 200, undefined, context)).items
      .findLast((entry) => entry.kind === "pi.tool-result" && entry.model?.[0]?.role === "toolResult" && entry.model[0].toolName === "alpha-tools_call");
    expect(imageEntry?.model?.[0]?.content).toEqual([
      { type: "text", text: "screenshot" },
      { type: "image", data: PNG, mimeType: "image/png" },
    ]);
    await say("beta search");
    expect(await lastText(factory, "beta-tools_search")).toBe("beta_pong: Pong beta");
    for (let i = 0; i < 50 && beta.gets.length < 1; i++) await sleep(20);
    expect(beta.gets.some((res) => !res.writableEnded)).toBe(true);
    await say("beta describe");
    expect(await lastText(factory, "beta-tools_describe")).toContain("beta_pong");
    await say("beta call");
    expect(await lastText(factory, "beta-tools_call")).toBe('ran beta_pong {"id":"2"}');
    await say("bash");
    expect(await lastText(factory, "bash")).toBe("absent");
    alpha.armExpiry();
    faux.setResponses([call("alpha-tools_call", { tool: "alpha_ping", arguments: { id: "3" } }), fauxAssistantMessage("h")]);
    await say("alpha call after expiry");
    expect(await lastText(factory, "alpha-tools_call")).toBe('ran alpha_ping {"id":"3"}');
    expect(alpha.seenAuth).toContain(`Bearer ${ALPHA}`);
    expect(beta.seenAuth).toContain(`Bearer ${BETA}`);
    expect(alpha.seenAuth).not.toContain(`Bearer ${BETA}`);
    const settings = readFileSync(join(dir, ".swf", "settings.json"), "utf8");
    const transcript = JSON.stringify((await factory.root.entries({ order: "ascending" }, 200, undefined, context)).items);
    for (const needle of [ALPHA, BETA, NOTIFY]) {
      expect(settings).not.toContain(needle);
      expect(transcript).not.toContain(needle);
    }
    expect(transcript).toContain("alpha search");
  });

  it("puts each server's description and instructions in the model's system prompt, and names a server it cannot reach", async () => {
    const alpha = await fakeMcp([tool("alpha_ping", "Ping")], { description: "Alpha knowledge base", instructions: `Write durable facts with remember.\n${"x".repeat(7000)}` });
    const quiet = await fakeMcp([tool("quiet_ping", "Ping")]);
    const { app, faux, factory } = await fauxApp(
      {
        extensionSettings: {
          mcp: {
            servers: [
              { name: "alpha", url: alpha.url },
              { name: "quiet", url: quiet.url },
              { name: "gone", url: "http://127.0.0.1:9/mcp", expose: ["ping"] },
            ],
          },
        },
      },
      { harnessFiles: { "mcp.mjs": mcpFile() } },
    );
    open.push(app);
    let section = "";
    faux.setResponses([
      (request) => {
        section = request.messages.flatMap((message) => (message.role === "system" ? [message.sections?.mcp ?? ""] : [])).join("");
        return fauxAssistantMessage("ok");
      },
    ]);
    expect((await (await factory.root.submit({ type: "input", content: "hi" }, context)).wait(context)).status).toBe("done");
    const block = /^<mcp>\n([\s\S]*)\n<\/mcp>$/.exec(section)?.[1] ?? "";
    expect(block).toContain("alpha: Alpha knowledge base\nServer tools are reached through alpha-tools_search, alpha-tools_describe and alpha-tools_call.\nWrite durable facts with remember.");
    expect(block).toContain("[instructions cut at 6000 characters]");
    expect(block.length).toBeLessThan(6800);
    expect(block).toContain("\n\nquiet\nServer tools are reached through quiet-tools_search, quiet-tools_describe and quiet-tools_call.\n\n");
    expect(block).toMatch(/gone: exposed tools are not registered \(.+ at load\); use gone-tools_call until the factory reloads\.\ngone: not connected \(.+\)\. gone-tools_search retries\./);
    expect((await factory.root.agent(context)).tools.map((entry) => entry.name)).toContain("gone-tools_call");
  });

  it("registers exposed tools with the server's schema, and hides and refuses denied tools", async () => {
    const schema = { type: "object", properties: { text: { type: "string", description: "what to keep" } }, required: ["text"] };
    const alpha = await fakeMcp([
      { name: "remember", description: "Keep a durable fact", inputSchema: schema },
      tool("search", "Search pages"),
      tool("reveal_secret", "Show a secret"),
      tool("forget_fact", "Drop a fact"),
      tool("list_pages", "List pages"),
    ], { instructions: "Use search before external lookup." });
    const { app, faux, factory } = await fauxApp(
      { extensionSettings: { mcp: { servers: [{ name: "alpha", url: alpha.url, expose: ["remember", "search"], deny: ["reveal_*", "forget_?act"] }] } } },
      { harnessFiles: { "mcp.mjs": mcpFile() } },
    );
    open.push(app);
    const remember = (await factory.root.agent(context)).tools.find((entry) => entry.name === "alpha-remember");
    expect(remember?.description).toBe("Keep a durable fact");
    expect(remember?.parameters).toEqual(schema);
    const say = async (text: string) => (await (await factory.root.submit({ type: "input", content: text }, context)).wait(context)).status;
    let section = "";
    faux.setResponses([
      (request) => {
        section = request.messages.flatMap((message) => (message.role === "system" ? [message.sections?.mcp ?? ""] : [])).join("");
        return call("alpha-remember", { text: "Laneway ships Fridays" });
      },
      fauxAssistantMessage("a"),
      call("alpha-search", { query: "Fridays" }), fauxAssistantMessage("b"),
      call("alpha-tools_search", {}), fauxAssistantMessage("c"),
      call("alpha-tools_call", { tool: "reveal_secret", arguments: {} }), fauxAssistantMessage("d"),
      call("alpha-tools_describe", { tool: "forget_fact" }), fauxAssistantMessage("e"),
    ]);
    await say("remember");
    expect(section).toContain("alpha\nServer tool <tool> is alpha-<tool> for remember, search; reach any other through alpha-tools_search, alpha-tools_describe and alpha-tools_call.\nUse search before external lookup.");
    expect(await lastText(factory, "alpha-remember")).toBe('ran remember {"text":"Laneway ships Fridays"}');
    await say("native search");
    expect(await lastText(factory, "alpha-search")).toBe('ran search {"query":"Fridays"}');
    await say("tools search");
    expect(await lastText(factory, "alpha-tools_search")).toBe("remember: Keep a durable fact\nsearch: Search pages\nlist_pages: List pages");
    await say("reveal");
    expect(await lastText(factory, "alpha-tools_call")).toContain("alpha tool reveal_secret is denied");
    await say("describe");
    expect(await lastText(factory, "alpha-tools_describe")).toContain("no alpha tool named forget_fact");
  });

  it("fails the module load when an exposed name is not on the server", async () => {
    const alpha = await fakeMcp([tool("remember", "Keep")]);
    const { app } = await fauxApp(
      { extensionSettings: { mcp: { servers: [{ name: "alpha", url: alpha.url, expose: ["remember", "recal"] }] } } },
      { harnessFiles: { "mcp.mjs": mcpFile() } },
    );
    open.push(app);
    const listing = (await app.operations.callFromBrowser("harness_list", {})) as { errors: { file: string; message: string }[] };
    expect(listing.errors).toEqual([{ file: "mcp.mjs", message: `MCP server alpha (${alpha.url}) lists no tool named recal; fix its expose list` }]);
  });

  it("checks a pasted header value, stores it as a credential, and reconnects with it", async () => {
    const GOOD = "Bearer good-credential-canary-51a";
    const WRONG = "Bearer wrong-credential-canary-0d2";
    const credentials = join(mkdtempSync(join(tmpdir(), "swf-mcp-cred-")), "auth.json");
    vi.stubEnv("SWF_CREDENTIALS_FILE", credentials);
    const alpha = await fakeMcp([tool("remember", "Keep"), tool("reveal_secret", "Show"), tool("list_pages", "List")], { auth: GOOD });
    const { app, faux, factory, dir } = await fauxApp(
      { extensionSettings: { mcp: { servers: [{ name: "alpha", url: alpha.url, headers: { Authorization: { credential: "alpha" } }, expose: ["remember"], deny: ["reveal_*"] }] } } },
      { harnessFiles: { "mcp.mjs": mcpFile() } },
    );
    open.push(app);
    try {
      const postConnect = async (args: object) => {
        const res = await fetch(`http://127.0.0.1:${app.port}/x/mcp/connect`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(args),
        });
        return { status: res.status, body: (await res.json()) as { text?: string; error?: string } };
      };
      expect(await postConnect({ server: "alpha", value: WRONG })).toEqual({
        status: 400,
        body: { error: expect.stringContaining("MCP server requires authentication") },
      });
      expect(await postConnect({ server: "alpha", value: GOOD })).toEqual({
        status: 200,
        body: { text: "alpha: connected, 3 tools, 1 exposed, 1 denied; reload the factory to register the exposed tools" },
      });
      expect(JSON.parse(readFileSync(credentials, "utf8"))).toEqual({ "swf:alpha": { type: "api_key", key: GOOD } });
      expect(await app.operations.callFromBrowser("mcp_connect", { server: "alpha" })).toBe("alpha: connected, 3 tools, 1 exposed, 1 denied; reload the factory to register the exposed tools");
      const mcpConnectTool = (await factory.root.agent(context)).tools.find((t) => t.name === "mcp_connect");
      expect(Object.keys((mcpConnectTool?.parameters as { properties?: Record<string, unknown> })?.properties ?? {})).toEqual(["server"]);
      const say = async (text: string) => (await (await factory.root.submit({ type: "input", content: text }, context)).wait(context)).status;
      faux.setResponses([
        call("alpha-tools_call", { tool: "list_pages", arguments: {} }), fauxAssistantMessage("a"),
        call("mcp_connect", { server: "alpha" }), fauxAssistantMessage("c"),
      ]);
      await say("list pages");
      expect(await lastText(factory, "alpha-tools_call")).toBe("ran list_pages {}");
      await say("agent checks");
      expect(await lastText(factory, "mcp_connect")).toMatch(/^alpha: connected, 3 tools/);
      expect(alpha.seenAuth).toContain(GOOD);
      await app.operations.callFromBrowser("config_set", { domain: "settings", key: "extensionSettings.mcp.servers.0.headers.Authorization", value: { credential: "beta" } });
      await expect(app.operations.callFromBrowser("config_set", { domain: "settings", key: "extensionSettings.mcp.servers.0.headers.Authorization", value: { credential: "beta", env: "BETA" } })).rejects.toThrow();
      expect(readFileSync(join(dir, ".swf", "settings.json"), "utf8")).not.toContain("credential-canary");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("reads a credential header at load and registers its exposed tools", async () => {
    const GOOD = "Bearer stored-credential-canary-9b4";
    const credentials = join(mkdtempSync(join(tmpdir(), "swf-mcp-cred-")), "auth.json");
    writeFileSync(credentials, JSON.stringify({ "swf:alpha": { type: "api_key", key: GOOD } }));
    vi.stubEnv("SWF_CREDENTIALS_FILE", credentials);
    const alpha = await fakeMcp([tool("remember", "Keep")], { auth: GOOD });
    try {
      const { app, factory } = await fauxApp(
        { extensionSettings: { mcp: { servers: [{ name: "alpha", url: alpha.url, headers: { Authorization: { credential: "alpha" } }, expose: ["remember"] }] } } },
        { harnessFiles: { "mcp.mjs": mcpFile() } },
      );
      open.push(app);
      expect((await factory.root.agent(context)).tools.map((entry) => entry.name)).toContain("alpha-remember");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("loads with no rows", async () => {
    const { app, factory } = await fauxApp({}, { harnessFiles: { "mcp.mjs": mcpFile() } });
    open.push(app);
    const listing = (await app.operations.callFromBrowser("harness_list", {})) as { errors: { file: string; message: string }[] };
    expect(listing.errors).toEqual([]);
    expect(factory.registry.snapshot().installed().map((each) => each.name)).toContain("mcp");
    const names = (await factory.root.agent(context)).tools.map((entry) => entry.name);
    expect(names.filter((name) => name.endsWith("-tools_search"))).toEqual([]);
    const { fields: [servers] } = (await app.operations.callFromBrowser("config_describe", { domain: "settings", key: "extensionSettings.mcp.servers" })) as { fields: { description: string }[] };
    expect(servers?.description).toMatch(/expose \(optional\): Server tool names to register as native tools/);
    expect(servers?.description).toMatch(/deny \(optional\): Glob patterns/);
    const setServers = (value: unknown) => app.operations.callFromBrowser("config_set", { domain: "settings", key: "extensionSettings.mcp.servers", value });
    for (const row of [{ name: "tools.search" }, { name: "alpha-tools" }, { name: "alpha", expose: ["tools_search"] }, { name: "alpha", expose: ["pages.search"] }]) {
      await expect(setServers([{ url: "http://example.test/mcp", ...row }])).rejects.toThrow();
    }
    await setServers([{ name: "alpha", url: "http://example.test/mcp", expose: ["tools_searcher", "search-v2"] }]);
  });
});
