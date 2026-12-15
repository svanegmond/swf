// The bench script the Bench collection starts (`bench_run`). Local and harmless: each row times a short CPU loop with jitter
// and reports the timing as its numbers. No model runs. It appends one JSON line per finished row to <dir>/<name>.jsonl and
// keeps <dir>/<name>.status.json current, so a browser reload or an agent reading the files sees the same run.
// argv: <dir> <name> <rows>
import { appendFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [dir, name, rowsArg] = process.argv.slice(2);
const total = Number(rowsArg);
const results = join(dir, `${name}.jsonl`);
const statusFile = join(dir, `${name}.status.json`);
const machines = ["laptop-a", "laptop-b", "laptop-c", "laptop-d", "laptop-e"];
const started = new Date().toISOString();
let done = 0;
let state = "running";

// Written beside and renamed over the status file, so a reader never sees half of it.
const write = () => {
  writeFileSync(`${statusFile}.tmp`, JSON.stringify({ name, state, done, total, started, pid: process.pid, source: results }));
  renameSync(`${statusFile}.tmp`, statusFile);
};
const stop = () => {
  state = "stopped";
  write();
  process.exit(0);
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
write();

const timed = (n) => {
  const t0 = performance.now();
  let x = 0;
  for (let i = 0; i < n; i++) x = (x + i * 7919) % 1000003;
  return { ms: performance.now() - t0, x };
};

for (let row = 0; row < total; row++) {
  await new Promise((resolve) => setTimeout(resolve, 800 + Math.random() * 1200));
  const { ms } = timed(2_000_000);
  const machine = machines[row % machines.length];
  const prefill = Math.round(900 + Math.random() * 300);
  const decode = Math.round(40 + Math.random() * 25);
  const firstToken = +(ms / 1000 + Math.random() * 0.2).toFixed(3);
  const total_ = +(firstToken + 1 + Math.random() * 2).toFixed(3);
  appendFileSync(results, JSON.stringify({ row: `r${row + 1}`, machine, prefill, decode, firstToken, total: total_, answer: `Run ${row + 1} on ${machine}: the timed loop took ${ms.toFixed(1)} ms.` }) + "\n");
  done = row + 1;
  write();
}
state = "done";
write();
