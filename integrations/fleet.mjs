// Dial other factories over their browser route: JSON-RPC on /ws, one socket per call.
// A timer keeps pages/fleet.surface.json current with no model turn, and marks the ui.nav pill named "Fleet" (when there is one) through bar_mark.
// The bearer is a named credential (sdk.host.credentials), never a settings value.
const LIST_MS = 3_000;
const CALL_MS = 15_000;
const BOARD_PATH = "pages/fleet.surface.json";
const FIRST_POLL_MS = 10_000;
const DEFAULT_POLL_MINUTES = 15;
const PILL = "Fleet";
const PILL_MAX_PILLS = 3;
const PILL_MAX_TEXT = 24;

const textOf = (error) => (error instanceof Error ? error.message : String(error));
const scrub = (text, secret) => (secret ? text.split(secret).join("[redacted]") : text);
/** Models often stringify nested tool args; remote ops need a real object. */
const rpcParams = (value) => {
  if (value === undefined) return undefined;
  let params = value;
  if (typeof params === "string") {
    try {
      params = JSON.parse(params);
    } catch {
      throw new Error("params must be an object or JSON object text");
    }
  }
  if (params === null || typeof params !== "object" || Array.isArray(params)) {
    throw new Error("params must be an object");
  }
  return params;
};

const originOf = (url) => {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("fleet target url is not a URL");
  }
  if (parsed.username || parsed.password) throw new Error("fleet target url must not contain a user or password");
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("fleet target url must be http or https");
  return parsed.origin;
};

export default (sdk) => {
  const rows = () => {
    const targets = sdk.host.store.settings().extensionSettings?.fleet?.targets;
    if (targets === undefined) return [];
    if (!Array.isArray(targets)) throw new Error("extensionSettings.fleet.targets must be a list");
    return targets;
  };
  const bearer = async (row) => {
    const value = await sdk.host.credentials.read(row.credential);
    if (!value) throw new Error(`no credential named ${row.credential}`);
    return value;
  };
  // Calls are human-paced, so each opens its own socket: no pool, reconnect rule, or teardown hook.
  const rpc = (row, secret, method, params, timeout) =>
    new Promise((resolve, reject) => {
      const ws = new WebSocket(`${originOf(row.url).replace(/^http/, "ws")}/ws`, { headers: { Authorization: `Bearer ${secret}` } });
      let settled = false;
      const finish = (settle, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        ws.close();
        settle(value);
      };
      const timer = setTimeout(() => finish(reject, new Error(`no answer in ${timeout / 1000} s`)), timeout);
      ws.addEventListener("open", () => ws.send(JSON.stringify({ t: "rpc", id: 1, method, params: params ?? {} })));
      ws.addEventListener("message", (event) => {
        let message;
        try {
          message = JSON.parse(String(event.data));
        } catch {
          return;
        }
        if (message?.t !== "rpc" || message.id !== 1) return;
        if (message.ok) finish(resolve, message.result);
        else finish(reject, new Error(typeof message.error === "string" ? message.error : "rpc failed"));
      });
      ws.addEventListener("error", () => finish(reject, new Error("cannot connect, or the key was refused")));
      ws.addEventListener("close", () => finish(reject, new Error("connection closed before an answer")));
    });
  const probe = async (row) => {
    const entry = { id: row.id, url: "[invalid url]", ok: false, revision: null, bootedAt: null, problems: null, recentReportsCount: null };
    let secret;
    try {
      entry.url = originOf(row.url);
      secret = await bearer(row);
      const status = await rpc(row, secret, "factory_status", {}, LIST_MS);
      return {
        ...entry,
        ok: true,
        revision: status?.revision ?? null,
        bootedAt: status?.bootedAt ?? null,
        problems: status?.problems ?? null,
        recentReportsCount: Array.isArray(status?.recentReports) ? status.recentReports.length : null,
      };
    } catch (error) {
      return { ...entry, error: scrub(textOf(error), secret) };
    }
  };
  const pollMinutes = () => sdk.host.store.settings().extensionSettings?.fleet?.pollMinutes ?? DEFAULT_POLL_MINUTES;
  const listTargets = () => Promise.all(rows().map(probe));
  const faultsOf = (entry) => Object.entries(entry.problems ?? {}).filter(([, text]) => text).map(([name]) => name);
  const toneOf = (entry) => {
    if (!entry.ok) return "danger";
    return faultsOf(entry).length > 0 || entry.recentReportsCount > 0 ? "accent" : "success";
  };
  const detailOf = (entry) => {
    if (!entry.ok) return entry.error ?? "no answer";
    const booted = typeof entry.bootedAt === "number" ? `booted ${new Date(entry.bootedAt).toISOString().slice(0, 16).replace("T", " ")}Z` : "boot time unknown";
    const faults = faultsOf(entry);
    return [
      `revision ${entry.revision?.slice(0, 7) ?? "unknown"}`,
      booted,
      faults.length > 0 ? `problems: ${faults.join(", ")}` : null,
      entry.recentReportsCount > 0 ? `${entry.recentReportsCount} recent faults` : null,
    ].filter(Boolean).join(" · ");
  };
  // No timestamp inside: the file changes only when the fleet does, so the page's unread dot means something.
  const boardOf = (entries) => ({
    blocks: [
      { kind: "heading", text: "Fleet" },
      ...entries.map((entry) => ({ kind: "status", label: entry.id, tone: toneOf(entry), detail: detailOf(entry) })),
      ...entries.filter((entry) => toneOf(entry) !== "success").map((entry) => ({
        kind: "callout",
        tone: toneOf(entry),
        title: entry.id,
        markdown: `Ask Lead: "look at ${entry.id}: what failed since it last booted?"`,
      })),
    ],
  });
  const pillText = (id, what) => `${id.slice(0, PILL_MAX_TEXT - what.length - 1).replace(/[-_]+$/, "")} ${what}`;
  // What the pill says: a tone for the worst target, a count of targets needing a look, and one sub-pill each for the first few. All quiet clears it.
  const markOf = (entries) => {
    const bad = entries.filter((entry) => toneOf(entry) !== "success");
    if (bad.length === 0) return {};
    const pills = bad.slice(0, PILL_MAX_PILLS).map((entry) => ({
      text: pillText(entry.id, !entry.ok ? "down" : entry.recentReportsCount > 0 ? `${entry.recentReportsCount} faults` : "problems"),
      tone: toneOf(entry),
    }));
    return { tone: bad.some((entry) => !entry.ok) ? "danger" : "accent", count: bad.length, pills };
  };
  // A mark that outlives its poller would lie, so it expires after two missed polls. A factory with no Fleet pill is normal: nothing to mark.
  const markPill = async (entries) => {
    const minutes = Math.max(pollMinutes(), DEFAULT_POLL_MINUTES);
    try {
      await sdk.host.call("bar_mark", { id: PILL, ...markOf(entries), ttlSeconds: minutes * 120 });
    } catch (error) {
      if (!/no top-bar pill/.test(textOf(error))) console.error(`[fleet] pill mark failed: ${textOf(error)}`);
    }
  };
  const refreshBoard = async () => {
    const entries = await listTargets();
    if (entries.length === 0) return { written: false, path: BOARD_PATH, targets: 0 };
    await markPill(entries);
    const text = `${JSON.stringify(boardOf(entries), null, 2)}\n`;
    let current;
    try {
      current = sdk.host.files.read(BOARD_PATH).content.toString("utf8");
    } catch {
      current = undefined;
    }
    if (current === text) return { written: false, path: BOARD_PATH, targets: entries.length };
    sdk.host.files.write(BOARD_PATH, Buffer.from(text));
    return { written: true, path: BOARD_PATH, targets: entries.length };
  };
  sdk.host.operation({
    name: "fleet_list",
    description: "Ask each configured factory for factory_status over /ws: revision, boot time, problems, and a count of recent faults. One target's failure stays on that target.",
    args: {},
    replay: "safe",
    run: async () => ({ targets: await listTargets() }),
  });
  sdk.host.operation({
    name: "fleet_board",
    description: `Poll every configured factory now and rewrite ${BOARD_PATH} (a rendered page) when the fleet changed. A timer does this every pollMinutes; no model runs.`,
    args: {},
    replay: "safe",
    run: refreshBoard,
  });
  let timer;
  const tick = async () => {
    const minutes = pollMinutes();
    try {
      if (minutes > 0) await refreshBoard();
    } catch (error) {
      console.error(`[fleet] board refresh failed: ${textOf(error)}`);
    }
    timer = setTimeout(tick, Math.max(minutes, 1) * 60_000);
    timer.unref();
  };
  timer = setTimeout(tick, FIRST_POLL_MS);
  timer.unref();
  sdk.host.onClose(() => clearTimeout(timer));
  sdk.host.operation({
    name: "fleet_call",
    description: "Call one operation on a configured factory over its /ws JSON-RPC, using that target's stored bearer.",
    args: {
      target: sdk.schema.str({ description: "Target id from extensionSettings.fleet.targets" }),
      method: sdk.schema.str({ description: "Operation name on the target factory, such as entries_summary or workspace_read" }),
      params: sdk.schema.opt(sdk.schema.unknown({
        description: "Arguments object for that operation (a JSON object). Omit when it takes none. JSON object text is parsed.",
      })),
    },
    run: async (args) => {
      const row = rows().find((item) => item.id === args.target);
      if (!row) throw new Error(`no fleet target named ${args.target}`);
      const secret = await bearer(row);
      try {
        return await rpc(row, secret, args.method, rpcParams(args.params), CALL_MS);
      } catch (error) {
        throw new Error(scrub(textOf(error), secret));
      }
    },
  });
  const target = sdk.schema.obj({
    id: sdk.schema.str({
      pattern: "^[a-z][a-z0-9_-]{0,40}$",
      description: "Name fleet_call uses as target. Lowercase letters, digits, _ and -.",
    }),
    url: sdk.schema.str({
      pattern: "^https?:\\/\\/[^@\\s]+$",
      description: "Origin of the remote factory. http or https, with no user or password in the URL.",
    }),
    credential: sdk.schema.str({
      pattern: "^[a-z][a-z0-9_-]{0,40}$",
      description: "Name of the bearer token in this factory's credentials file. The token is not stored in settings.",
    }),
  });
  return {
    name: "fleet",
    title: "Fleet",
    description: "Dial other factories: fleet_list reports their status, fleet_call runs one of their operations, and fleet_board keeps a page of their health current.",
    settings: sdk.schema.obj({
      targets: sdk.schema.arr(target, {
        description: "Remote factories to dial. Each row is an id, an origin, and a credential name.",
      }),
      pollMinutes: sdk.schema.opt(sdk.schema.int({
        minimum: 0,
        description: `Minutes between board refreshes of ${BOARD_PATH}. 0 turns the timer off. Default ${DEFAULT_POLL_MINUTES}.`,
      })),
    }),
    extension: sdk.defineExtension({ name: "fleet" }),
  };
};
