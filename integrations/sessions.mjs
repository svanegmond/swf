// A template: the Sessions collection, the live agent conversations, one popover per session. Copy it into harness_engineering/
// with `npm run integrations -- sessions`. It reads only what an agent can read: the same operations, through host.call.
//   sessions_list   read   one card per team agent or helper that is not archived (collection `list`)
//   sessions_get    read   one session as blocks: context, tokens, tool calls, and the live transcript (collection `get`)
//   sessions_stat   read   one number of one session, polled by the stat blocks' `source`
// A session's status is the Board's: `sdk.seatStatus` over `conversation_run` (busy, failed, queued) and team_state (decisions, status line).
// A change in a session's status signals the collection, so the card's status and the strip dot follow.
// Turns are not shown: no read operation counts them.
const POLL_MS = 1500;
const STAT_MS = 3000;

const fmt = (n) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : `${n}`);

export default (sdk) => {
  const { host, seatStatus } = sdk;
  const { str } = sdk.schema;

  // Every session: a root of the tree that is not archived. Team agents have a handle; helpers name the conversation that spawned them.
  const sessions = async () => {
    const [tree, team] = await Promise.all([host.call("conversation_branches", {}), host.call("team_state", {})]);
    const labels = new Map(tree.roots.map((root) => [root.conversationId, root.label]));
    const open = Object.values(team.operator);
    return Promise.all(tree.roots.filter((root) => !root.archived).map(async (root) => {
      const run = await host.call("conversation_run", { conv: root.conversationId });
      const decisions = root.handle ? open.filter((item) => item.agent === root.handle && item.decision).length : 0;
      const { status, line } = seatStatus(run, decisions, root.handle ? team.status[root.handle] : undefined);
      return {
        conv: root.conversationId,
        title: root.label,
        owner: root.handle ? `@${root.handle}` : labels.get(root.spawnParentId) ?? "helper",
        status,
        doing: line,
      };
    }));
  };
  const LABELS = { "needs-you": "needs you", busy: "working", failed: "failed", idle: "idle" };
  const TONES = { "needs-you": "accent", busy: "accent", failed: "danger", idle: "neutral" };
  const statusOf = (session) => ({ label: LABELS[session.status], tone: TONES[session.status] });
  const find = async (item) => {
    const conv = Number(item);
    const session = (await sessions()).find((each) => each.conv === conv);
    if (!session) throw new Error(`no session ${item}`);
    return session;
  };
  const usage = async (conv) => {
    const report = await host.call("traces_report", { conv });
    return {
      input: report.models.reduce((sum, row) => sum + row.input, 0),
      output: report.models.reduce((sum, row) => sum + row.output, 0),
      calls: report.tools.reduce((sum, row) => sum + row.calls, 0),
    };
  };

  // Poll every session's status; a change in it is a change signal, so the list and open detail refetch.
  let signature = "";
  const timer = setInterval(async () => {
    try {
      const next = (await sessions()).map((each) => `${each.conv}:${each.status}`).join(",");
      // The first tick signals too: a change between boot and that tick is not lost.
      if (next !== signature) host.collections.changed("sessions");
      signature = next;
    } catch {
      // A failed read is not a change; the next tick tries again.
    }
  }, POLL_MS);
  timer.unref();
  host.onClose(() => clearInterval(timer));

  host.operation({
    name: "sessions_list",
    replay: "safe",
    description: "The agent sessions (team agents and helpers), as collection cards. Working ones are marked.",
    args: {},
    run: async () => {
      const list = await sessions();
      const working = list.filter((each) => each.status === "busy").length;
      return {
        header: { title: "Sessions", pills: [{ label: `${working} working`, tone: working ? "accent" : "neutral" }] },
        cards: list.map((each) => ({
          id: `${each.conv}`,
          title: each.title,
          status: statusOf(each),
          summary: each.doing,
          fields: [{ label: "owner", value: each.owner }],
          open: "popover",
        })),
      };
    },
  });

  host.operation({
    name: "sessions_get",
    replay: "safe",
    description: "One agent session as collection blocks: its context, tokens, tool calls, and its transcript as it streams.",
    args: { item: str({ description: "Conversation id of the session" }) },
    run: async (args) => {
      const session = await find(args.item);
      const { percent, tokens, contextWindow } = await host.call("context_info", { conv: session.conv });
      const spend = await usage(session.conv);
      const source = (stat) => ({ operation: "sessions_stat", args: { item: args.item, stat }, everMs: STAT_MS });
      return {
        header: { title: session.title, pills: [statusOf(session)] },
        blocks: [
          { kind: "stat", id: "context", label: "context", value: fmt(tokens), unit: contextWindow ? `of ${fmt(contextWindow)}` : undefined, source: source("context") },
          { kind: "stat", id: "percent", label: "used", value: percent === null ? "—" : `${Math.round(percent)}%`, source: source("percent") },
          { kind: "stat", id: "in", label: "tokens in", value: fmt(spend.input), source: source("in") },
          { kind: "stat", id: "out", label: "tokens out", value: fmt(spend.output), source: source("out") },
          { kind: "stat", id: "calls", label: "tool calls", value: `${spend.calls}`, source: source("calls") },
          { kind: "transcript", id: "transcript", conv: session.conv },
        ],
      };
    },
  });

  host.operation({
    name: "sessions_stat",
    replay: "safe",
    description: "One number of a session, as the stat block the session's detail shows: context, percent, in, out, calls.",
    args: { item: str({ description: "Conversation id" }), stat: str({ description: "context, percent, in, out or calls" }) },
    run: async (args) => {
      const session = await find(args.item);
      const id = `stat-${args.stat}`;
      if (args.stat === "context" || args.stat === "percent") {
        const info = await host.call("context_info", { conv: session.conv });
        if (args.stat === "percent") return { kind: "stat", id, label: "used", value: info.percent === null ? "—" : `${Math.round(info.percent)}%` };
        return { kind: "stat", id, label: "context", value: fmt(info.tokens), unit: info.contextWindow ? `of ${fmt(info.contextWindow)}` : undefined };
      }
      const spend = await usage(session.conv);
      if (args.stat === "in") return { kind: "stat", id, label: "tokens in", value: fmt(spend.input) };
      if (args.stat === "out") return { kind: "stat", id, label: "tokens out", value: fmt(spend.output) };
      if (args.stat === "calls") return { kind: "stat", id, label: "tool calls", value: `${spend.calls}` };
      throw new Error(`no stat ${args.stat}`);
    },
  });

  return {
    name: "sessions",
    title: "Sessions",
    description: "A demo collection: the live agent sessions, each a popover with its context, tokens and streaming transcript.",
    extension: sdk.defineExtension({ name: "sessions" }),
    collections: [{ id: "sessions", title: "Sessions", icon: "spark", list: "sessions_list", get: "sessions_get" }],
  };
};
