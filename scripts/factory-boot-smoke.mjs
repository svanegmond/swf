// Same contract as the factory image without Docker: empty SWF_ROOT boots and /api/health is ok.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const data = mkdtempSync(join(tmpdir(), "swf-boot-smoke-"));
const port = 18000 + Math.floor(Math.random() * 2000);

const child = spawn(process.execPath, [join(root, "scripts", "factory-entrypoint.mjs")], {
  cwd: root,
  env: {
    ...process.env,
    SWF_ROOT: data,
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
let ok = false;
try {
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`server exited early (${child.exitCode})\n${output}`);
    try {
      const response = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (response.ok) {
        const body = await response.json();
        if (body?.ok === true) {
          ok = true;
          break;
        }
      }
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  if (!ok) throw new Error(`health never became ok\n${output}`);
  console.log("ok: empty SWF_ROOT boot answered /api/health");
} finally {
  child.kill("SIGTERM");
  await new Promise((r) => child.on("exit", r));
  rmSync(data, { recursive: true, force: true });
}
