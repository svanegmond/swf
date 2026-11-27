// Panic path: the UI will not load after a self-modification. Restore the last good commit, rebuild, restart.
// Saves the broken tree on a rescue branch first, so nothing is lost.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const workspace = resolve(process.env.SWF_ROOT ?? root);
const run = (cmd, args) => spawnSync(cmd, args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
const fail = (message) => {
  console.error(`doctor: ${message}`);
  process.exit(1);
};

const good = run("git", ["rev-parse", "--verify", "--quiet", "swf-good"]);
if (good.status !== 0) fail("no swf-good tag yet. It is set after the first healthy boot under `npm start`. Use `git log` to pick a commit and `git reset --hard <sha>`.");
const goodSha = good.stdout.trim();
const head = run("git", ["rev-parse", "HEAD"]).stdout.trim();
const status = run("git", ["status", "--porcelain"]).stdout.trim();

let rescue;
if (status !== "" || head !== goodSha) {
  const original = run("git", ["rev-parse", "--abbrev-ref", "HEAD"]).stdout.trim();
  const branch = `rescue/${new Date().toISOString().replace(/[:.]/g, "-")}`;
  if (run("git", ["checkout", "-q", "-b", branch]).status !== 0) fail("could not create a rescue branch");
  run("git", ["add", "-A"]);
  run("git", ["-c", "user.name=doctor", "-c", "user.email=doctor@localhost", "commit", "-q", "--allow-empty", "-m", "doctor: snapshot of the broken tree"]);
  rescue = branch;
  console.log(`doctor: broken state saved on branch ${branch}`);
  if (run("git", ["checkout", "-q", original]).status !== 0) fail(`could not return to ${original}`);
}
const reset = run("git", ["reset", "--hard", goodSha]);
if (reset.status !== 0) fail(reset.stderr);
console.log(`doctor: restored ${goodSha.slice(0, 8)} (swf-good)`);

const install = run("npm", ["install", "--no-audit", "--no-fund"]);
if (install.status !== 0) fail(`npm install failed:\n${install.stderr}`);
const build = run("npx", ["vite", "build"]);
if (build.status !== 0) fail(`build of the good commit failed:\n${build.stdout}\n${build.stderr}`);
console.log("doctor: client rebuilt");

// A reload the agent asked for never shipped: keep its sentinel (so the resumed factory_reload finds its taskId) and record the rollback.
const sentinelFile = join(workspace, ".swf", "reload.json");
let sentinel = { taskId: 0, requestedAt: Date.now(), reason: "doctor", state: "requested", rolledBack: { to: goodSha.slice(0, 8), rescue } };
try {
  const pending = JSON.parse(readFileSync(sentinelFile, "utf8"));
  if (pending.state === "requested") sentinel = { ...pending, rolledBack: { to: goodSha.slice(0, 8), rescue } };
} catch {
  // no sentinel yet
}
mkdirSync(join(workspace, ".swf"), { recursive: true });
writeFileSync(sentinelFile, `${JSON.stringify(sentinel)}\n`);
console.log("doctor: done. A running server keeps the code it booted with: restart it (stop `npm start` and run it again) to load the restored code.");
