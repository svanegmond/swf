// npm run integrations -- <name>… [--to <dir>]   copy integration modules (and the _ helpers) into harness_engineering/.
import { copyFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const to = resolve(args.includes("--to") ? args[args.indexOf("--to") + 1] : root, "harness_engineering");
const names = [...new Set(args.filter((arg, i) => !arg.startsWith("--") && args[i - 1] !== "--to"))];
const available = readdirSync(join(root, "integrations")).filter((file) => file.endsWith(".mjs") && !file.startsWith("_")).map((file) => file.slice(0, -4));
if (names.length === 0 || names.some((name) => !available.includes(name))) {
  console.error(`usage: npm run integrations -- <name>… [--to <dir>]\navailable: ${available.join(", ")}`);
  process.exit(1);
}
mkdirSync(to, { recursive: true });
for (const file of readdirSync(join(root, "integrations")).filter((f) => f.startsWith("_"))) copyFileSync(join(root, "integrations", file), join(to, file));
for (const name of names) {
  copyFileSync(join(root, "integrations", `${name}.mjs`), join(to, `${name}.mjs`));
  console.log(`${existsSync(join(to, `${name}.mjs`)) ? "copied" : "failed"} ${name} -> ${to}`);
}
console.log("Set the environment named in integrations/README.md, then restart (Settings > Harness > Rebuild & restart).");
