// A separate, read-only process that exports the factory's state to Prometheus straight from its SQLite file, so monitoring
// keeps working when the factory process is down or wedged. pi-durable opens the storage with `readOnly: true`: nothing here
// can write, resume a run or start a task.
//   SWF_ROOT=/path/to/factory EXPORTER_PORT=9464 node server/exporter.ts
import { createServer } from "node:http";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { createRegistry, Harness, InboxDoc, LiveDoc } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { existsSync, statSync } from "node:fs";
import { Metrics } from "./host.ts";
import { makePaths } from "./paths.ts";
import { check, policyFromEnv } from "./security.ts";
import { usageTotals } from "./traces.ts";
import { TeamAgents } from "./team.ts";

const context = BACKGROUND_CONTEXT;
const paths = makePaths();
if (!existsSync(paths.dbFile)) {
  console.error(`[exporter] no database at ${paths.dbFile}`);
  process.exit(1);
}
const harness = await Harness.open(await openNodeSqliteStorage(paths.dbFile), { models: createModels(), registry: createRegistry(), readOnly: true, settings: { documentRetentionMs: 0 } }, context);
const reserved = await harness.root(context).catch(() => undefined);
// Lead's current conversation: a rewrite moves it off the reserved root.
const leadId = async () => (await harness.snapshot(TeamAgents, context))?.lead ?? reserved?.id;
const metrics = new Metrics();
const started = Date.now() / 1000;

metrics.gauge("swf_exporter_up", "1 while the read-only exporter can read the factory database", () => 1);
metrics.gauge("swf_db_bytes", "Size of factory.sqlite", () => statSync(paths.dbFile).size);
metrics.gauge("swf_db_age_seconds", "Seconds since factory.sqlite (or its WAL) was last modified", () => {
  const times = [paths.dbFile, `${paths.dbFile}-wal`].filter(existsSync).map((file) => statSync(file).mtimeMs);
  return Math.round((Date.now() - Math.max(...times)) / 1000);
});
metrics.gauge("swf_exporter_start_time_seconds", "Unix time the exporter started", () => started);
if (reserved) {
  metrics.gauge("swf_run_busy", "1 while the root conversation is working on a run", async () => ((await harness.snapshot(LiveDoc, (await leadId())!, context))?.run === undefined ? 0 : 1));
  metrics.gauge("swf_run_failure", "1 for the reason the newest run ended without an answer, until dismissed or the next run starts", async () => {
    const live = await harness.snapshot(LiveDoc, (await leadId())!, context);
    return live?.runFailure ? [{ labels: { reason: live.runFailure.reason }, value: 1 }] : [];
  });
  metrics.gauge("swf_inbox_queued", "Messages queued behind the current run", async () => (await harness.snapshot(InboxDoc, (await leadId())!, context))?.items.length ?? 0);
  metrics.gauge("swf_tasks_live", "Unfinished durable tasks and their state, as stored", async () => {
    const inspection = await harness.inspect(context);
    const counts = new Map<string, number>();
    for (const task of inspection.tasks) {
      const key = `${task.record.kind}\u0000${task.state.kind}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return [...counts].map(([key, value]) => ({ labels: { kind: key.split("\u0000")[0]!, state: key.split("\u0000")[1]! }, value }));
  });
  metrics.gauge("swf_cost_dollars", "Session billed spend (subscription models are nominal and left out)", async () => (await usageTotals(harness)).cost);
}

const policy = policyFromEnv();
const server = createServer(async (request, response) => {
  const verdict = check(policy, request);
  if (!verdict.ok) return void response.writeHead(verdict.status).end(`${verdict.message}\n`);
  if (new URL(request.url ?? "/", "http://x").pathname !== "/metrics") return void response.writeHead(404).end();
  response.writeHead(200, { "content-type": "text/plain; version=0.0.4" }).end(await metrics.render());
});
const port = Number(process.env.EXPORTER_PORT ?? 9464);
server.listen(port, process.env.EXPORTER_HOST ?? "127.0.0.1", () => console.log(`[exporter] read-only metrics for ${paths.dbFile} on http://127.0.0.1:${port}/metrics`));
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void harness.close(context).then(() => process.exit(0)));
