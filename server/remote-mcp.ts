import { McpClient, McpSessionExpiredError, StreamableHttpTransport, type CallToolResult } from "@earendil-works/pi-mcp";
import { arr, map, obj, opt, str, union, type Schema } from "@earendil-works/pi-schema";
import { CREDENTIAL_NAME, type NamedCredentials } from "./credential-store.ts";

const NAME = /^[a-z][a-z0-9_]{0,32}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/;
const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;
/** Tools the module registers as `<row>-<wrapper>` for every row; an exposed tool may not take one. Row names hold no dash, so the first dash is the separator. */
const WRAPPERS = ["tools_search", "tools_describe", "tools_call"];
/** An exposable tool name in settings: provider-safe characters, and not a wrapper. */
const EXPOSE_PATTERN = `^(?!(?:${WRAPPERS.join("|")})$)${TOOL_NAME.source.slice(1)}`;
/** `<row>-<tool>` must fit TOOL_NAME's 64, so an exposed name gets what the row name leaves: one branch per row name length. */
const EXPOSED_FITS = Array.from({ length: 33 }, (_, index) => ({ properties: { name: { maxLength: index + 1 }, expose: { items: { maxLength: 62 - index } } } }));

/** Where a header value lives: a host environment variable, or a named credential in the factory's credentials file. */
type HeaderSource = { env: string } | { credential: string };

type McpServerRow = {
  name: string;
  url: string;
  headers: Record<string, HeaderSource>;
  /** Server tool names registered as native tools `<name>-<tool>`. */
  expose: string[];
  /** Globs over server tool names, hidden from search and refused by call. */
  deny: string[];
};

/** Settings object stored at extensionSettings.mcp. */
export const mcpSettingsSchema: Schema = obj({
  servers: opt(
    arr(
      Object.assign(obj({
        name: str({
          pattern: NAME.source,
          description: "Tool prefix, without a dash. The agent gets <name>-tools_search, <name>-tools_describe, and <name>-tools_call, plus <name>-<tool> for each exposed tool.",
        }),
        url: str({
          pattern: "^https?:\\/\\/[^@\\s]+$",
          description: "Streamable HTTP endpoint. http or https, with no user or password in the URL.",
        }),
        headers: opt(
          map(
            union([
              obj({
                env: str({
                  pattern: "^[A-Za-z_][A-Za-z0-9_]*$",
                  description: "Host environment variable that holds this header value. The value is not stored in settings.",
                }),
              }),
              obj({
                credential: str({
                  pattern: CREDENTIAL_NAME.source,
                  description: "Named credential in the factory's credentials file, set by Connect in Settings, Tools. The value is not stored in settings.",
                }),
              }),
            ]),
            { description: "Header name to where its value lives: { env: \"VAR\" } or { credential: \"name\" }." },
          ),
        ),
        expose: opt(
          arr(str({ pattern: EXPOSE_PATTERN }), {
            description:
              "Server tool names to register as native tools named <name>-<tool>, at most 64 characters in all, with the server's own description and input schema, so the agent calls them without <name>-tools_search. The factory connects at load; a name the server does not list fails the load. Empty: only the three wrapper tools.",
          }),
        ),
        deny: opt(
          arr(str({ minLength: 1 }), {
            description:
              "Glob patterns (* and ?) over server tool names. A matching tool is left out of <name>-tools_search and <name>-tools_describe, and <name>-tools_call refuses it. It cannot also be exposed. Empty: nothing is denied.",
          }),
        ),
      }), { anyOf: EXPOSED_FITS }),
      { description: "Remote Streamable HTTP MCP servers. Each name adds three tools, plus one per exposed tool. An empty list adds none." },
    ),
  ),
});

function bad(message: string): Error {
  return new Error(message);
}

/** Rows from extensionSettings.mcp.servers. Undefined means no servers. */
export function parseMcpServers(value: unknown): McpServerRow[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw bad("servers must be a list");
  const seen = new Set<string>();
  return value.map((entry, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw bad(`servers[${index}] must be an object`);
    const row = entry as { name?: unknown; url?: unknown; headers?: unknown; expose?: unknown; deny?: unknown };
    if (typeof row.name !== "string" || !NAME.test(row.name)) throw bad(`servers[${index}].name must match ${NAME.source}: no dash, which separates it from the tool name`);
    if (seen.has(row.name)) throw bad(`servers[${index}].name is duplicated`);
    seen.add(row.name);
    if (typeof row.url !== "string") throw bad(`servers[${index}].url must be a string`);
    let url: URL;
    try {
      url = new URL(row.url);
    } catch {
      throw bad(`servers[${index}].url is not a URL`);
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") throw bad(`servers[${index}].url must be http or https`);
    if (url.username !== "" || url.password !== "") throw bad(`servers[${index}].url must not contain a user or password`);
    const headers: Record<string, HeaderSource> = {};
    if (row.headers !== undefined) {
      if (!row.headers || typeof row.headers !== "object" || Array.isArray(row.headers)) throw bad(`servers[${index}].headers must be an object`);
      for (const [name, spec] of Object.entries(row.headers as Record<string, unknown>)) {
        if (!HEADER_NAME.test(name)) throw bad(`servers[${index}].headers has a bad header name`);
        const { env, credential, ...rest } = spec && typeof spec === "object" && !Array.isArray(spec) ? (spec as { env?: unknown; credential?: unknown }) : { env: undefined, credential: undefined };
        if (Object.keys(rest).length > 0 || (typeof env === "string") === (typeof credential === "string")) {
          throw bad(`servers[${index}].headers.${name} must be { env } or { credential }`);
        }
        if (typeof env === "string") {
          if (!ENV_NAME.test(env)) throw bad(`servers[${index}].headers.${name}.env is not an environment variable name`);
          headers[name] = { env };
        } else {
          if (!CREDENTIAL_NAME.test(credential as string)) throw bad(`servers[${index}].headers.${name}.credential is not a credential name`);
          headers[name] = { credential: credential as string };
        }
      }
    }
    const names = (field: "expose" | "deny", valid: (name: string) => boolean): string[] => {
      const list = row[field];
      if (list === undefined) return [];
      if (!Array.isArray(list) || !list.every((item): item is string => typeof item === "string" && valid(item))) {
        throw bad(`servers[${index}].${field} must be a list of ${field === "expose" ? "tool names" : "glob patterns"}`);
      }
      return [...new Set(list)];
    };
    const expose = names("expose", (name) => TOOL_NAME.test(name) && `${row.name}-${name}`.length <= 64);
    const deny = names("deny", (pattern) => pattern.length > 0);
    const parsed = { name: row.name, url: row.url, headers, expose, deny };
    for (const tool of expose) {
      if (WRAPPERS.includes(tool)) throw bad(`servers[${index}].expose: ${row.name}-${tool} is already a wrapper tool`);
      if (toolDenied(parsed, tool)) throw bad(`servers[${index}].expose: ${tool} is also denied`);
    }
    return parsed;
  });
}

const glob = (pattern: string): RegExp => new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*").replaceAll("?", ".")}$`);

/** True when a deny glob of the row matches the server tool name. */
export function toolDenied(row: Pick<McpServerRow, "deny">, tool: string): boolean {
  return row.deny.some((pattern) => glob(pattern).test(tool));
}

/** The save-time form of parseMcpServers: the message of the first problem in the stored settings, or undefined. */
export function mcpSettingsProblem(value: unknown): string | undefined {
  try {
    parseMcpServers((value as { servers?: unknown } | null)?.servers);
    return undefined;
  } catch (error) {
    return (error as Error).message;
  }
}

/** Environment names declared by MCP header rows. Best-effort, so a bad row still strips a name it did parse. */
export function mcpHeaderEnvNames(settings: unknown): string[] {
  if (!settings || typeof settings !== "object") return [];
  const bag = (settings as { extensionSettings?: unknown }).extensionSettings;
  if (!bag || typeof bag !== "object" || Array.isArray(bag)) return [];
  const mcp = (bag as Record<string, unknown>).mcp;
  if (!mcp || typeof mcp !== "object" || Array.isArray(mcp)) return [];
  const servers = (mcp as { servers?: unknown }).servers;
  if (!Array.isArray(servers)) return [];
  const names: string[] = [];
  for (const row of servers) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const headers = (row as { headers?: unknown }).headers;
    if (!headers || typeof headers !== "object" || Array.isArray(headers)) continue;
    for (const spec of Object.values(headers as Record<string, unknown>)) {
      if (!spec || typeof spec !== "object" || Array.isArray(spec)) continue;
      const env = (spec as { env?: unknown }).env;
      if (typeof env === "string" && ENV_NAME.test(env)) names.push(env);
    }
  }
  return names;
}

/** Read header values from the host environment and named credentials. The error names the source, not the value. */
export async function headerValues(headers: Record<string, HeaderSource>, env: NodeJS.ProcessEnv, credentials: NamedCredentials): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const [name, spec] of Object.entries(headers)) {
    const value = "env" in spec ? env[spec.env] : await credentials.read(spec.credential);
    if (typeof value !== "string" || value.length === 0) {
      throw bad("env" in spec ? `header ${name}: ${spec.env} is not set` : `header ${name}: credential ${spec.credential} is not stored; connect it in Settings, Tools`);
    }
    out[name] = value;
  }
  return out;
}

type RemoteMcpContent = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

type RemoteMcp = {
  /** From the initialize handshake of the current session: the server's own operating contract, if it sent one. */
  readonly instructions: string | undefined;
  /** serverInfo.description from the initialize handshake, if the server sent one. */
  readonly description: string | undefined;
  listTools(): Promise<{ name: string; description?: string; inputSchema?: unknown }[]>;
  callTool(name: string, args: Record<string, unknown>): Promise<{ content: RemoteMcpContent[]; isError: boolean }>;
  close(): Promise<void>;
};

const IMAGE_MIME_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

function contentOf(result: CallToolResult): RemoteMcpContent[] {
  const content: RemoteMcpContent[] = [];
  for (const part of result.content ?? []) {
    if (part.type === "text") content.push({ type: "text", text: part.text });
    else if (part.type === "image") {
      if (!IMAGE_MIME_TYPES.has(part.mimeType)) throw bad(`unsupported MCP image MIME type: ${part.mimeType}`);
      if (part.data.length === 0 || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(part.data)) throw bad("invalid base64 MCP image content");
      content.push({ type: "image", data: part.data, mimeType: part.mimeType });
    } else content.push({ type: "text", text: `[${part.type}]` });
  }
  return content.length ? content : [{ type: "text", text: JSON.stringify(result) }];
}

async function connect(options: { url: string; headers: Record<string, string> }): Promise<McpClient> {
  // openGetStream stays at the client default (on). Nothing below subscribes to server
  // notifications: they must not become a transcript entry or a wake.
  const transport = new StreamableHttpTransport({ url: options.url, headers: options.headers });
  const client = new McpClient({ name: "swf", version: "0.1.0" });
  await client.connect(transport);
  return client;
}

/** One Streamable HTTP session. A 404 with a session reconnects once. */
export async function openRemoteMcp(options: { url: string; headers: Record<string, string> }): Promise<RemoteMcp> {
  let client = await connect(options);
  const once = async <T>(fn: (current: McpClient) => Promise<T>): Promise<T> => {
    try {
      return await fn(client);
    } catch (error) {
      if (!(error instanceof McpSessionExpiredError)) throw error;
      await client.close().catch(() => undefined);
      client = await connect(options);
      return fn(client);
    }
  };
  return {
    get instructions() {
      return client.instructions || undefined;
    },
    get description() {
      // serverInfo.description is newer than pi-mcp's Implementation type; the handshake object is kept as sent.
      const description = (client.serverInfo as { description?: unknown } | undefined)?.description;
      return typeof description === "string" && description.length > 0 ? description : undefined;
    },
    listTools: () => once((current) => current.listTools()),
    callTool: async (name, args) => {
      const result = await once((current) => current.callTool(name, args));
      return { content: contentOf(result), isError: result.isError === true };
    },
    close: () => client.close(),
  };
}
