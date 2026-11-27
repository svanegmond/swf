// One catalog of remote Streamable HTTP MCP servers.
// The client lives in the server package (sdk.remoteMcp). This file is copied into a factory
// data directory, so it cannot import @earendil-works/pi-mcp.
//
// GBrain rows (e.g. name `gbrain`): this module only wires the factory to the brain's MCP URL.
// - Factory: `extensionSettings.mcp.servers` row (url, Authorization credential or env,
//   optional expose + deny), bearer in SWF_CREDENTIALS_FILE via Settings → Tools → Connect,
//   then factory_reload when expose changes. Narrow the surface with expose/deny; see
//   integrations/gbrain.md and integrations/README.md § GBrain.
// - Brain process: dream, synthesis, embeddings, and provider keys live on the GBrain host under
//   `$GBRAIN_HOME/deploy/env` (operator-maintained, not in Git, not SWF's /etc/swf/*.env).
//   Restart the brain serve unit after editing that file; pin dream models with `gbrain config set`.
//   Do not put brain LLM keys in the factory environment or in MCP settings.
const TIMEOUT_MS = 10_000;

const within = async (work) => {
  let timer;
  try {
    return await Promise.race([
      work(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`no answer in ${TIMEOUT_MS / 1000} s`)), TIMEOUT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
};

export default async (sdk) => {
  const rows = sdk.remoteMcp.parseServers(sdk.host?.store.settings().extensionSettings?.mcp?.servers);
  const sessions = new Map();
  const clientFor = (row) => {
    let pending = sessions.get(row.name);
    if (!pending) {
      pending = (async () => {
        const headers = await sdk.remoteMcp.headerValues(row.headers, sdk.host.env, sdk.host.credentials);
        const client = await sdk.remoteMcp.open({ url: row.url, headers });
        sdk.host?.onClose(() => client.close());
        return client;
      })().catch((error) => {
        sessions.delete(row.name);
        throw error;
      });
      sessions.set(row.name, pending);
    }
    return pending;
  };
  const allowed = async (row) => (await (await clientFor(row)).listTools()).filter((tool) => !sdk.remoteMcp.denied(row, tool.name));
  const run = async (row, tool, args) => {
    if (sdk.remoteMcp.denied(row, tool)) throw new Error(`${row.name} tool ${tool} is denied by extensionSettings.mcp.servers deny`);
    const result = await (await clientFor(row)).callTool(tool, args ?? {});
    return { output: result.content, isError: result.isError };
  };
  const text = (value) => [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }];

  // Exposed tools carry the server's own schema, so the module lists tools once at load.
  // A server it cannot reach keeps its wrappers; a name the server does not list fails the load.
  const unexposed = new Map();
  const exposed = [];
  for (const row of rows.filter((each) => each.expose.length)) {
    let listed;
    try {
      listed = await within(async () => (await clientFor(row)).listTools());
    } catch (error) {
      unexposed.set(row.name, error.message);
      continue;
    }
    for (const name of row.expose) {
      const tool = listed.find((candidate) => candidate.name === name);
      if (!tool) throw new Error(`MCP server ${row.name} (${row.url}) lists no tool named ${name}; fix its expose list`);
      exposed.push(
        sdk.defineTool({
          name: `${row.name}-${name}`,
          description: tool.description || `${name} on the ${row.name} MCP server.`,
          parameters: tool.inputSchema ?? { type: "object" },
          execute: (args) => run(row, name, args),
        }),
      );
    }
  }

  const wrappers = rows.flatMap((row) => {
    const prefix = row.name;
    return [
      sdk.defineTool({
        name: `${prefix}-tools_search`,
        description: `List tools on the ${prefix} MCP server (name and one-line description), optionally filtered by a word. Use ${prefix}-tools_describe for arguments and ${prefix}-tools_call to run one.`,
        parameters: sdk.schema.obj({ query: sdk.schema.opt(sdk.schema.str()) }),
        replay: "safe",
        execute: async (args) => {
          const needle = args.query?.toLowerCase();
          const hits = (await allowed(row)).filter((tool) => !needle || `${tool.name} ${tool.description ?? ""}`.toLowerCase().includes(needle));
          const body = hits.map((tool) => `${tool.name}: ${String(tool.description ?? "").split("\n")[0]}`).join("\n");
          return { output: text(body || "no matching tools") };
        },
      }),
      sdk.defineTool({
        name: `${prefix}-tools_describe`,
        description: `Show the description and JSON input schema of one ${prefix} tool.`,
        parameters: sdk.schema.obj({ tool: sdk.schema.str() }),
        replay: "safe",
        execute: async (args) => {
          const tool = (await allowed(row)).find((candidate) => candidate.name === args.tool);
          if (!tool) throw new Error(`no ${prefix} tool named ${args.tool}; use ${prefix}-tools_search`);
          return { output: text(tool) };
        },
      }),
      sdk.defineTool({
        name: `${prefix}-tools_call`,
        description: `Run a ${prefix} tool by its server name with an arguments object, and return its text and image results.`,
        parameters: sdk.schema.obj({
          tool: sdk.schema.str(),
          arguments: sdk.schema.opt(sdk.schema.unknown({ description: "JSON object of arguments" })),
        }),
        execute: (args) => run(row, args.tool, typeof args.arguments === "string" ? JSON.parse(args.arguments) : args.arguments),
      }),
    ];
  });

  // One block per row: "<name>: <description>", how its server tool names map to agent tools, then the server's
  // instructions, so the agent reads each server's own contract in terms of the tools it has.
  const ABOUT_CAP = 6000;
  const tooling = (row) => {
    const generic = `${row.name}-tools_search, ${row.name}-tools_describe and ${row.name}-tools_call`;
    if (!row.expose.length || unexposed.has(row.name)) return `Server tools are reached through ${generic}.`;
    return `Server tool <tool> is ${row.name}-<tool> for ${row.expose.join(", ")}; reach any other through ${generic}.`;
  };
  const about = async (row) => {
    const missing = unexposed.has(row.name)
      ? `${row.name}: exposed tools are not registered (${unexposed.get(row.name)} at load); use ${row.name}-tools_call until the factory reloads.\n`
      : "";
    let client;
    try {
      client = await clientFor(row);
    } catch (error) {
      return `${missing}${row.name}: not connected (${error.message}). ${row.name}-tools_search retries.`;
    }
    const head = client.description ? `${row.name}: ${client.description}` : row.name;
    const body = client.instructions ?? "";
    const instructions = body.length > ABOUT_CAP ? `${body.slice(0, ABOUT_CAP)}\n[instructions cut at ${ABOUT_CAP} characters]` : body;
    return `${missing}${head}\n${tooling(row)}\n${instructions}`.trim();
  };
  const connectServer = async (server, value) => {
    const row = rows.find((each) => each.name === server);
    if (!row) throw new Error(`no MCP row named ${server} was loaded; add it to extensionSettings.mcp.servers and reload`);
    const stored = Object.values(row.headers).filter((spec) => "credential" in spec);
    if (value !== undefined && stored.length !== 1) throw new Error(`${server} needs exactly one { credential } header to take a value; it has ${stored.length}`);
    const credential = stored[0]?.credential;
    const candidate = { read: (name) => (value !== undefined && name === credential ? Promise.resolve(value) : sdk.host.credentials.read(name)) };
    const listed = await within(async () => {
      const client = await sdk.remoteMcp.open({ url: row.url, headers: await sdk.remoteMcp.headerValues(row.headers, sdk.host.env, candidate) });
      try {
        return await client.listTools();
      } finally {
        await client.close().catch(() => {});
      }
    });
    const missing = row.expose.filter((name) => !listed.some((tool) => tool.name === name));
    if (missing.length) throw new Error(`${server} lists no tool named ${missing.join(", ")}; fix its expose list`);
    if (value !== undefined) await sdk.host.credentials.write(credential, value);
    const live = sessions.get(server);
    sessions.delete(server);
    live?.then((client) => client.close()).catch(() => {});
    const denied = listed.filter((tool) => sdk.remoteMcp.denied(row, tool.name)).length;
    const reload = unexposed.has(server) ? "; reload the factory to register the exposed tools" : "";
    return `${server}: connected, ${listed.length} tools, ${row.expose.length} exposed, ${denied} denied${reload}`;
  };

  sdk.host.operation({
    name: "mcp_connect",
    description:
      "Connect one remote MCP row: initialize, list its tools, and report the tool, exposed and denied counts or the exact error.",
    args: {
      server: sdk.schema.str({ description: "Row name in extensionSettings.mcp.servers" }),
    },
    run: ({ server }) => connectServer(server),
  });

  // Settings, Tools POSTs here with a pasted header value so secrets never travel in tool/operation schemas.
  sdk.host.route("POST", "/x/mcp/connect", async (req) => {
    try {
      const body = req.json();
      const server = typeof body === "object" && body !== null && typeof body.server === "string" ? body.server : "";
      const value = typeof body === "object" && body !== null && typeof body.value === "string" ? body.value : undefined;
      if (!server) return { status: 400, body: { error: "server is required" } };
      return { status: 200, body: { text: await connectServer(server, value) } };
    } catch (error) {
      return { status: 400, body: { error: error.message } };
    }
  });

  const sections = rows.length
    ? [sdk.section("mcp", async () => (await Promise.all(rows.map(about))).filter(Boolean).join("\n\n") || undefined)]
    : [];
  return {
    name: "mcp",
    title: "Remote MCP",
    description: "Search, describe, and call tools on Streamable HTTP MCP servers from extensionSettings.mcp.servers, plus each row's exposed tools.",
    settings: sdk.remoteMcp.settingsSchema,
    extension: sdk.defineExtension({ name: "mcp", tools: [...wrappers, ...exposed], sections }),
  };
};
