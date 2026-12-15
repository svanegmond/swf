// A template: the Bench collection, benchmark runs collected as they run. Copy it (and _bench_run.mjs beside it) into
// harness_engineering/ with `npm run integrations -- bench`. Operations (the same ones an agent calls):
//   bench_list  read   one card per run (collection `list`)
//   bench_get   read   one run as blocks; `<name>/<row>` is one row's answer (collection `get`, and a row popover)
//   bench_run   write  start a run as a detached script ("+ run")
//   bench_stop  write  stop a running run ("Stop"); the script writes its own `stopped` status
// The script appends rows to bench/<name>.jsonl and writes bench/<name>.status.json. The `watch` globs make each line refresh
// the view, so the table grows as rows land.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = "bench";
const SCRIPT = fileURLToPath(new URL("./_bench_run.mjs", import.meta.url));
const MACHINES = ["laptop-a", "laptop-b", "laptop-c", "laptop-d", "laptop-e"];
const NAME = /^[a-z0-9][a-z0-9-]{0,40}$/i;
// Runs this process has asked to stop: a second Stop says so, until the script writes `stopped`.
const stopping = new Set();
// The script's pid is live only while it is the bench script: a dead pid, or one reused by another process, is not a run.
const scriptAlive = (pid) => {
  try {
    return execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" }).includes("_bench_run.mjs");
  } catch {
    return false;
  }
};

export default (sdk) => {
  const { host, workspace } = sdk;
  const { str, int, opt } = sdk.schema;
  const dir = join(workspace, DIR);
  const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
  // Every operation that takes a run name checks it here, so a name never reaches a path outside the bench directory.
  const status = (name) => {
    if (!NAME.test(name)) return undefined;
    const file = join(dir, `${name}.status.json`);
    if (!existsSync(file)) return undefined;
    const run = readJson(file);
    // A script that died (a reboot, a crash) never writes `stopped`: its run is stopped.
    return run.state === "running" && !scriptAlive(run.pid) ? { ...run, state: "stopped" } : run;
  };
  const rows = (name) => {
    const file = join(dir, `${name}.jsonl`);
    if (!NAME.test(name) || !existsSync(file)) return [];
    return readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
  };
  const runs = () => (existsSync(dir) ? readdirSync(dir).filter((file) => file.endsWith(".status.json")).map((file) => file.slice(0, -".status.json".length)) : []);
  const label = (run) => (run.state === "running" ? `running ${run.done}/${run.total}` : run.state === "done" ? "done" : `stopped ${run.done}/${run.total}`);
  const tone = (run) => (run.state === "running" ? "accent" : run.state === "done" ? "success" : "neutral");
  const best = (list) => (list.length ? Math.min(...list.map((row) => row.firstToken)).toFixed(2) : "—");

  host.operation({
    name: "bench_list",
    replay: "safe",
    description: "The benchmark runs, newest first, as collection cards.",
    args: {},
    run: () => {
      const cards = runs().map((name) => ({ run: status(name), name, rows: rows(name) })).filter((each) => each.run).reverse();
      const running = cards.filter((each) => each.run.state === "running").length;
      return {
        header: { title: "Bench", pills: [{ label: `${running} running`, tone: running ? "accent" : "neutral" }] },
        cards: cards.map(({ run, name, rows: list }) => ({
          id: name,
          title: name,
          status: { label: label(run), tone: tone(run) },
          summary: `best first token ${best(list)} s`,
          fields: [{ label: "rows", value: `${run.done}/${run.total}` }],
        })),
      };
    },
  });

  host.operation({
    name: "bench_get",
    replay: "safe",
    description: "One benchmark run as collection blocks. `<name>/<row>` returns that row's answer alone, for a row popover.",
    args: { item: str({ description: "Run name, or <run name>/<row id> for one row" }) },
    run: (args) => {
      const [name, row] = args.item.split("/");
      const run = status(name);
      if (!run) throw new Error(`no run ${name}`);
      const list = rows(name);
      if (row !== undefined) {
        const found = list.find((each) => each.row === row);
        if (!found) throw new Error(`no row ${row} in ${name}`);
        return { header: { title: `${found.machine} ${found.row}` }, updatedAt: run.started, blocks: [{ kind: "markdown", markdown: found.answer }] };
      }
      const cols = [
        { id: "machine", label: "Machine" },
        { id: "speed", label: "prefill / decode" },
        { id: "decode", label: "tok/s", align: "right", sort: true },
        { id: "first", label: "first token", align: "right", sort: true },
        { id: "total", label: "total", align: "right", sort: true },
      ];
      const tableRows = list.map((each) => ({
        id: each.row,
        cells: {
          machine: each.machine,
          speed: { bar: [{ label: "prefill", value: each.prefill, tone: "accent" }, { label: "decode", value: each.decode, tone: "success" }] },
          decode: `${each.decode}`,
          first: `${each.firstToken.toFixed(2)} s`,
          total: `${each.total.toFixed(2)} s`,
        },
        open: "popover",
      }));
      for (let index = list.length; index < run.total; index++) {
        tableRows.push({ id: `q${index + 1}`, cells: { machine: MACHINES[index % MACHINES.length], speed: "queued", decode: "", first: "", total: "" }, dim: true });
      }
      const header = {
        title: name,
        pills: [{ label: label(run), tone: tone(run) }],
        actions: run.state === "running" ? [{ id: "stop", label: "Stop", tone: "danger", operation: "bench_stop", args: { name: "$item" } }] : [],
      };
      return {
        header,
        updatedAt: run.started,
        blocks: [
          { kind: "stat", label: "rows", value: `${run.done}/${run.total}` },
          { kind: "stat", label: "best first token", value: best(list), unit: list.length ? "s" : undefined },
          { kind: "stat", label: "started", value: run.started.slice(11, 19) },
          { kind: "stat", label: "source", value: `${name}.jsonl` },
          {
            kind: "table",
            id: "rows",
            columns: cols,
            rows: tableRows,
            sorts: [
              { column: "decode", label: "tok/s", dir: "desc" },
              { column: "first", label: "first token", dir: "asc" },
              { column: "total", label: "total", dir: "asc" },
            ],
          },
        ],
      };
    },
  });

  host.operation({
    name: "bench_run",
    description: "Start a benchmark run: `rows` timed rows under `name`, default a timestamp name.",
    args: { name: opt(str({ description: "Run name: letters, digits, dashes" })), rows: opt(int({ minimum: 1, maximum: 50, description: "Rows to time (default 5)" })) },
    run: (args) => {
      const name = args.name ?? `run-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}`;
      if (!NAME.test(name)) throw new Error(`bad run name ${name}`);
      if (status(name)) throw new Error(`run ${name} exists`);
      mkdirSync(dir, { recursive: true });
      const total = args.rows ?? 5;
      // The run is detached so it outlives this call and a browser reload; its status file is the state.
      const child = spawn(process.execPath, [SCRIPT, dir, name, String(total)], { detached: true, stdio: "ignore" });
      child.unref();
      // The card shows "running 0/n" at once; the script takes over the file from its first line.
      const started = new Date().toISOString();
      writeFileSync(join(dir, `${name}.status.json`), JSON.stringify({ name, state: "running", done: 0, total, started, pid: child.pid, source: join(dir, `${name}.jsonl`) }));
      host.collections.changed("bench", name);
      return { name, rows: total };
    },
  });

  host.operation({
    name: "bench_stop",
    description: "Stop a running benchmark run. Its rows so far stay.",
    args: { name: str({ description: "Run name" }) },
    run: (args) => {
      const run = status(args.name);
      if (!run) throw new Error(`no run ${args.name}`);
      if (run.state !== "running") throw new Error(`run ${args.name} is ${run.state}`);
      if (stopping.has(args.name)) throw new Error(`run ${args.name} is already stopping`);
      stopping.add(args.name);
      process.kill(run.pid, "SIGTERM");
      host.collections.changed("bench", args.name);
      return { name: args.name, stopping: true };
    },
  });

  return {
    name: "bench",
    title: "Bench",
    description: "A demo collection: benchmark runs collected as they run, under bench/.",
    extension: sdk.defineExtension({ name: "bench" }),
    collections: [
      {
        id: "bench",
        title: "Bench",
        owner: "ui",
        icon: "tasks",
        list: "bench_list",
        get: "bench_get",
        watch: ["bench/*.jsonl", "bench/*.status.json"],
        actions: [{ id: "run", label: "+ run", tone: "accent", operation: "bench_run", args: {} }],
      },
    ],
  };
};
