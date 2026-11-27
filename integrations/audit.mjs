// Append-only audit log: every committed entry (user input, assistant tool calls, tool results, alerts) as one JSON
// line per entry in <workspace>/.swf/audit/YYYY-MM-DD.jsonl (override with SWF_AUDIT_DIR). It observes stored commits through
// the harness, so what it records is exactly what the factory durably holds. Arguments and results are truncated.
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const clip = (value, n = 600) => {
  const text = typeof value === "string" ? value : JSON.stringify(value ?? null);
  return text.length > n ? `${text.slice(0, n)}…` : text;
};

export default (sdk) => {
  const host = sdk.host;
  if (!host) throw new Error("needs the host seam");
  // created on the first record, not at load: a dry-load (the reload check) must not write into the workspace
  const dir = host.env.SWF_AUDIT_DIR ?? join(host.paths.swfDir, "audit");
  const write = (record) => {
    try {
      mkdirSync(dir, { recursive: true });
      appendFileSync(join(dir, `${new Date().toISOString().slice(0, 10)}.jsonl`), `${JSON.stringify(record)}\n`);
    } catch {
      // the log must never break the factory
    }
  };
  // observation is synchronous and must not throw; the harness is reached through the host seam
  host.harness.observeCommits({
    advance(publication) {
      for (const change of publication.changes) {
        if (change.type !== "entry") continue;
        const entry = change.value;
        if (!entry?.kind) continue;
        const message = entry.model?.[0];
        const base = { ts: new Date().toISOString(), seq: publication.seq, entry: entry.id, conversation: entry.conversationId, kind: entry.kind };
        if (entry.kind === "pi.assistant" && message?.role === "assistant") {
          for (const block of message.content) {
            if (block.type === "toolCall") write({ ...base, tool: block.name, args: clip(block.arguments) });
          }
        } else if (entry.kind === "pi.tool-result") write({ ...base, tool: message?.toolName, isError: message?.isError === true, result: clip(message?.content?.[0]?.text) });
        else if (entry.kind === "pi.user") write({ ...base, text: clip(message?.content, 400) });
        else if (!entry.kind.startsWith("pi.")) write({ ...base, data: clip(entry.data, 400) });
      }
    },
    end() {},
  });
  return {
    name: "audit",
    title: "Audit log",
    description: "Appends every committed entry (inputs, tool calls and results, alerts) to a daily JSONL file under .swf/audit/.",
    extension: sdk.defineExtension({ name: "audit" }),
  };
};
