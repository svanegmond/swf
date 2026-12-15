// Container entry: seed an empty SWF_ROOT once, then serve. The program stays in the image workdir.
import { cpSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const codeRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const data = process.env.SWF_ROOT || "/data";

mkdirSync(data, { recursive: true });
mkdirSync(join(data, "harness_engineering"), { recursive: true });

const prompt = join(data, "SYSTEM_PROMPT.md");
if (!existsSync(prompt)) {
  cpSync(join(codeRoot, "templates", "default", "SYSTEM_PROMPT.md"), prompt);
}

const child = spawn(process.execPath, [join(codeRoot, "server", "index.ts")], {
  cwd: codeRoot,
  env: process.env,
  stdio: "inherit",
});
child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  process.exit(code ?? 1);
});
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => child.kill(signal));
}
