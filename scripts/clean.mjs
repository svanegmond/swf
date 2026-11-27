// npm run clean -- [--yes]
// Return the factory data plane to first-boot shape: conversation and harness config gone, pages and prompt stay.
// Deletes everything under .swf/ (including factory.sqlite) except instance.json
// so the server re-seeds settings, cron, ui, and themes on next start. Requires --yes after the plan is printed.
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const codeRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const workspace = resolve(process.env.SWF_ROOT ?? codeRoot);
const yes = process.argv.includes("--yes");

const swfDir = join(workspace, ".swf");
const keepUnderSwf = new Set(["instance.json"]);

function listSwfRemovals() {
  const paths = [];
  if (!existsSync(swfDir)) return paths;
  for (const name of readdirSync(swfDir)) {
    if (keepUnderSwf.has(name)) continue;
    paths.push(join(swfDir, name));
  }
  return paths;
}

function describe(path) {
  try {
    const st = statSync(path);
    return st.isDirectory() ? `${path}/` : path;
  } catch {
    return path;
  }
}

const toRemove = listSwfRemovals();

console.log(`SWF_ROOT=${workspace}`);
console.log("Keeps: pages/, SYSTEM_PROMPT.md, harness_engineering/, .swf/instance.json (if present)");
console.log("Next start re-seeds default .swf/settings.json, cron.json, ui.json, and themes.");

if (toRemove.length === 0) {
  console.log("\nNothing to clean (no database files and .swf is already empty aside from instance.json).");
  process.exit(0);
}

console.log("\nWill remove:");
for (const path of toRemove.sort()) console.log(`  ${describe(path)}`);

if (!yes) {
  console.error("\nRefusing without --yes. Stop the factory first, then: npm run clean -- --yes");
  process.exit(1);
}

for (const path of toRemove) {
  rmSync(path, { recursive: true, force: true });
}

console.log("\nclean: done. Run npm start (or let supervise relaunch) for a fresh conversation and config.");
