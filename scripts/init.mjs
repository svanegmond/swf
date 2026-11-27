// npm run init -- <dir> [--template name]
// Mount a factory next to an existing codebase: scaffold .swf/, pages/ and a SYSTEM_PROMPT.md stub (the workspace's
// own additions; the install supplies the base) into <dir>. The factory code stays in this install; the agent's
// workspace (and file scope) becomes <dir>. For an independent copy that evolves on its own, use `npm run mint`.
import { cpSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const template = args.includes("--template") ? args[args.indexOf("--template") + 1] : "default";
const target = args.find((arg, i) => !arg.startsWith("--") && args[i - 1] !== "--template");
if (!target) {
  console.error("usage: npm run init -- <dir> [--template name]");
  process.exit(1);
}
const dir = resolve(target);
const templateDir = join(root, "templates", template);
if (!existsSync(templateDir)) {
  console.error(`no template "${template}" (have: ${readdirSync(join(root, "templates")).join(", ")})`);
  process.exit(1);
}
mkdirSync(dir, { recursive: true });
const copy = (from, to) => {
  if (existsSync(to)) return console.log(`kept   ${to}`);
  cpSync(from, to, { recursive: true });
  console.log(`wrote  ${to}`);
};
for (const entry of readdirSync(templateDir)) copy(join(templateDir, entry), join(dir, entry));
if (existsSync(join(root, "harness_engineering"))) copy(join(root, "harness_engineering"), join(dir, "harness_engineering"));
mkdirSync(join(dir, ".swf", "themes"), { recursive: true });
mkdirSync(join(dir, "pages"), { recursive: true });
console.log(`\nNext steps:\n  cd ${root}\n  SWF_ROOT=${dir} PORT=4901 npm start\n  open http://localhost:4901\n\nThe settings, cron, themes and ui files are created with defaults on first boot.`);
