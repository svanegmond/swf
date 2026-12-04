// Boot an empty workspace and check the served UI and health endpoint.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const data = mkdtempSync(join(tmpdir(), "swf-boot-smoke-"));
const port = 18000 + Math.floor(Math.random() * 2000);

const child = spawn(process.execPath, [join(root, "scripts", "factory-entrypoint.mjs")], {
  cwd: root,
  env: {
    ...process.env,
    SWF_ROOT: data,
    SWF_HOST: "127.0.0.1",
    PORT: String(port),
    SWF_INFERENCE_API_KEY: process.env.SWF_INFERENCE_API_KEY || "sk-smoke-not-a-real-key",
    SWF_EGRESS_URL: "",
    SWF_EGRESS_KEY: "",
  },
  stdio: ["ignore", "pipe", "pipe"],
});

let output = "";
child.stdout.on("data", (chunk) => {
  output += chunk;
});
child.stderr.on("data", (chunk) => {
  output += chunk;
});

const deadline = Date.now() + 30_000;
let healthy = false;
try {
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`server exited early (${child.exitCode})\n${output}`);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (response.ok && (await response.json()).ok === true) {
        healthy = true;
        break;
      }
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 200));
      continue;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  if (!healthy) throw new Error(`GET /api/health never returned ok\n${output}`);

  const page = await fetch(`http://127.0.0.1:${port}/`);
  if (!page.ok) throw new Error(`GET / returned ${page.status}`);
  if (!(await page.text()).includes('<div id="root">')) throw new Error("GET / omitted the app mount element");
  console.log("ok: GET / serves the app shell");
  console.log("ok: empty SWF_ROOT boot answered /api/health");
} finally {
  if (child.exitCode === null) {
    await new Promise((resolve) => {
      child.once("exit", resolve);
      child.kill("SIGTERM");
    });
  }
  rmSync(data, { recursive: true, force: true });
}
