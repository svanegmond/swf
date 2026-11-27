// Supervisor for the factory server: rebuild the client, run the server, relaunch when it exits.
// factory_reload (and the UI restart button) write .swf/reload.json and exit 0; this loop rebuilds and relaunches,
// and pi-durable's resume() continues the interrupted run. After a healthy boot (health, then a WebSocket hello and one RPC) on a clean git tree it moves the
// `swf-good` tag to HEAD: that is the commit `npm run doctor` restores.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const workspace = resolve(process.env.SWF_ROOT ?? root);
const immutable = existsSync(join(root, ".swf-immutable"));
const instance = (() => {
  try {
    return JSON.parse(readFileSync(join(workspace, ".swf", "instance.json"), "utf8"));
  } catch {
    return {};
  }
})();
const port = Number(process.env.PORT ?? instance.port ?? 4900);
const log = (...parts) => console.log(`[supervisor ${new Date().toISOString().slice(11, 19)}]`, ...parts);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Build into dist.tmp and swap on success, so a failing build never leaves a half-empty dist. */
function build() {
  const tmp = join(root, "client", "dist.tmp");
  rmSync(tmp, { recursive: true, force: true });
  // The vite bin directly: npx adds about 0.4s to every build.
  const result = spawnSync(process.execPath, [join(root, "node_modules", "vite", "bin", "vite.js"), "build", "--outDir", tmp, "--emptyOutDir"], { cwd: root, encoding: "utf8" });
  if (result.status !== 0) {
    const text = `${result.stdout}\n${result.stderr}`;
    mkdirSync(join(workspace, ".swf"), { recursive: true });
    writeFileSync(join(workspace, ".swf", "build-error.log"), text);
    log("client build FAILED, keeping the previous dist. See .swf/build-error.log");
    console.log(text.split("\n").slice(-12).join("\n"));
    return false;
  }
  rmSync(join(root, "client", "dist"), { recursive: true, force: true });
  renameSync(tmp, join(root, "client", "dist"));
  rmSync(join(workspace, ".swf", "build-error.log"), { force: true });
  return true;
}

function git(...args) {
  return spawnSync("git", args, { cwd: root, encoding: "utf8" });
}

async function healthy() {
  for (let i = 0; i < 40; i++) {
    try {
      if ((await fetch(`http://127.0.0.1:${port}/api/health`)).ok) return true;
    } catch {
      // not up yet
    }
    await sleep(500);
  }
  return false;
}

/** What the browser does first: open /ws, receive hello, make one RPC that must succeed. A server whose socket or RPC is dead is not "good". */
function wsSmoke() {
  const headers = process.env.SWF_KEY ? { authorization: `Bearer ${process.env.SWF_KEY}` } : {};
  return new Promise((resolveSmoke) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
    const done = (ok, why) => {
      clearTimeout(timer);
      if (!ok) log(`websocket smoke check failed: ${why}`);
      ws.close();
      resolveSmoke(ok);
    };
    const timer = setTimeout(() => done(false, "timed out"), 10_000);
    ws.onerror = () => done(false, "connection refused or rejected");
    ws.onmessage = (event) => {
      const message = JSON.parse(String(event.data));
      if (message.t === "hello") ws.send(JSON.stringify({ t: "rpc", id: 1, method: "factory_status" }));
      else if (message.t === "rpc" && message.id === 1) done(message.ok, message.ok ? "" : message.error);
    };
  });
}

let child;
let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    stopping = true;
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      setTimeout(() => process.exit(0), 3000).unref();
    } else process.exit(0);
  });
}

const parsedMaxRapid = Number(process.env.SWF_MAX_RAPID_CRASHES);
const MAX_RAPID = Number.isFinite(parsedMaxRapid) && parsedMaxRapid > 0 ? Math.floor(parsedMaxRapid) : 5;
let rapid = 0;
while (!stopping) {
  if (immutable) rmSync(join(workspace, ".swf", "build-error.log"), { force: true });
  else build();
  const started = Date.now();
  child = spawn("node", [join(root, "server", "index.ts")], { cwd: root, stdio: "inherit", env: process.env });
  const exited = new Promise((resolveExit) => child.once("exit", (code, signal) => resolveExit({ code, signal })));
  healthy().then(async (ok) => {
    if (!ok || child.exitCode !== null) return;
    if (!(await wsSmoke())) return log("healthy over HTTP but the WebSocket or RPC is broken; swf-good not moved");
    const dirty = git("status", "--porcelain").stdout.trim() !== "";
    if (existsSync(join(root, ".git")) && !dirty) {
      git("tag", "-f", "swf-good", "HEAD");
      log(`healthy; swf-good -> ${git("rev-parse", "--short", "HEAD").stdout.trim()}`);
    } else log(`healthy${dirty ? " (tree has uncommitted changes, swf-good not moved)" : ""}`);
  });
  const { code, signal } = await exited;
  if (stopping) process.exit(0);
  const lived = Date.now() - started;
  rapid = lived < 10_000 ? rapid + 1 : 0;
  if (rapid >= MAX_RAPID) {
    log(`fatal: server crashed ${rapid} times within 10s of launch; giving up. If the last change broke it, run: npm run doctor`);
    process.exit(1);
  }
  log(`server exited (code ${code}, signal ${signal}) after ${(lived / 1000).toFixed(1)}s; relaunching`);
  if (rapid >= 3) {
    log("the server keeps dying right after launch. If the last change broke it, run: npm run doctor");
    await sleep(Math.min(30_000, 2000 * 2 ** rapid));
  }
}
