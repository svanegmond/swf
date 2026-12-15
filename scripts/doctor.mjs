// Panic path: the UI will not load after a self-modification.
// Diagnose the tree against swf-good and print repair steps. Does not mutate git, install, or rebuild.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const workspace = resolve(process.env.SWF_ROOT ?? root);
const run = (cmd, args) => spawnSync(cmd, args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

const say = (message) => {
  console.log(`doctor: ${message}`);
};

const good = run("git", ["rev-parse", "--verify", "--quiet", "swf-good"]);
if (good.status !== 0) {
  say("no swf-good tag yet. It is set after the first healthy boot under `npm start`.");
  say("pick a known-good commit with `git log`, then `git reset --hard <sha>`, `npm install`, `npx vite build`, and restart the server.");
  process.exit(1);
}

const goodSha = good.stdout.trim();
const head = run("git", ["rev-parse", "HEAD"]).stdout.trim();
const branch = run("git", ["rev-parse", "--abbrev-ref", "HEAD"]).stdout.trim();
const status = run("git", ["status", "--porcelain"]).stdout.trim();
const dirty = status !== "";
const atGood = head === goodSha;

say(`HEAD ${head.slice(0, 8)} on ${branch}`);
say(`swf-good ${goodSha.slice(0, 8)}`);
if (atGood) say("HEAD matches swf-good");
else say(`HEAD is not swf-good (diverged)`);
if (dirty) {
  say("working tree is dirty:");
  for (const row of status.split("\n")) console.log(`  ${row}`);
} else {
  say("working tree is clean");
}

const instance = [
  ".swf/settings.json",
  ".swf/cron.json",
  ".swf/ui.json",
].map((rel) => ({ rel, ok: existsSync(join(workspace, rel)) }));
for (const { rel, ok } of instance) say(`${rel} ${ok ? "present" : "missing (boot will seed defaults)"}`);

if (atGood && !dirty) {
  say("no git repair needed. If the server still will not boot, inspect `.swf/settings.json` (SE-12), `.swf/build-error.log`, and the supervisor log; then restart `npm start`.");
  process.exit(0);
}

say("recommended repair (run by hand; doctor does not change the tree):");
if (dirty) {
  say("1. Save work: `git checkout -b rescue/<time> && git add -A && git commit -m \"rescue: broken tree\"` (return to your branch after).");
}
const step = dirty ? 2 : 1;
say(`${step}. Restore code: ` + "`git reset --hard swf-good`");
say(`${step + 1}. ` + "`npm install --no-audit --no-fund && npx vite build`");
say(`${step + 2}. Restart the server (npm start). Instance config under .swf/ is gitignored: reset does not change it; a bad .swf/settings.json still needs a hand edit or delete-and-reseed.`);
process.exit(1);
