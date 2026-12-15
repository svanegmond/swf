// npm run mint -- <dir> [--template name] [--port N] [--modules install|link|copy]
// Fork this factory into <dir>: its own source, git history, SQLite file, port and config. Self-modifications made
// there never touch this copy. Tracked and unignored files only (working-tree versions), no node_modules, no database.
// Instance config (.swf/settings.json, ui.json) is gitignored, so it is not copied; the copy's first boot seeds it.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (name, fallback) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback);
const target = args.find((arg, i) => !arg.startsWith("--") && !args[i - 1]?.startsWith("--"));
if (!target) {
  console.error("usage: npm run mint -- <dir> [--template name] [--port N] [--modules install|link|copy]");
  process.exit(1);
}
const dir = resolve(target);
const template = opt("template", "default");
const modules = opt("modules", "install");
const sh = (cmd, cmdArgs, cwd = dir, extra = {}) => {
  const result = spawnSync(cmd, cmdArgs, { cwd, encoding: "utf8", ...extra });
  if (result.status !== 0) {
    console.error(`mint: ${cmd} ${cmdArgs.join(" ")} failed\n${result.stdout}\n${result.stderr}`);
    process.exit(1);
  }
  return result.stdout;
};

if (existsSync(dir) && readdirSync(dir).length > 0) {
  console.error(`mint: ${dir} is not empty`);
  process.exit(1);
}
const templateDir = join(root, "templates", template);
if (!existsSync(templateDir)) {
  console.error(`mint: no template "${template}" (have: ${readdirSync(join(root, "templates")).join(", ")})`);
  process.exit(1);
}

const freePort = () =>
  new Promise((ok, bad) => {
    const server = createServer();
    server.once("error", bad);
    server.listen(0, () => {
      const { port } = server.address();
      server.close(() => ok(port));
    });
  });
const port = Number(opt("port", await freePort()));

mkdirSync(dir, { recursive: true });
const parent = sh("git", ["rev-parse", "--short", "HEAD"], root).trim();
const files = sh("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], root).split("\0").filter(Boolean);
let copied = 0;
for (const file of files) {
  // the copy starts with no pages, no scheduled jobs and none of this instance's history or proof
  if (file.startsWith("proof/") || file.startsWith("pages/") || file === ".swf/instance.json") continue;
  const from = join(root, file);
  if (!existsSync(from)) continue;
  mkdirSync(dirname(join(dir, file)), { recursive: true });
  cpSync(from, join(dir, file));
  copied++;
}
cpSync(templateDir, dir, { recursive: true, force: true });
mkdirSync(join(dir, ".swf"), { recursive: true });
writeFileSync(join(dir, ".swf", "cron.json"), `${JSON.stringify({ jobs: {} }, null, 2)}\n`);
writeFileSync(join(dir, ".swf", "instance.json"), `${JSON.stringify({ name: dir.split("/").pop(), port, parent, template, mintedAt: new Date().toISOString() }, null, 2)}\n`);

sh("git", ["init", "-q", "-b", "main"]);
sh("git", ["add", "-A"]);
sh("git", ["-c", "user.name=swf-mint", "-c", "user.email=mint@localhost", "commit", "-q", "-m", `minted from swf@${parent} (template ${template})`]);

if (modules === "install") sh("npm", ["install", "--no-audit", "--no-fund"], dir, { stdio: ["ignore", "pipe", "pipe"] });
else if (modules === "link") symlinkSync(join(root, "node_modules"), join(dir, "node_modules"));
else if (modules === "copy") cpSync(join(root, "node_modules"), join(dir, "node_modules"), { recursive: true });

sh("npx", ["vite", "build"], dir);
console.log(
  `minted ${dir}\n  files: ${copied}  parent: swf@${parent}  template: ${template}  port: ${port}\n\nNext steps:\n  cd ${dir} && npm start\n  open http://localhost:${port}`,
);
