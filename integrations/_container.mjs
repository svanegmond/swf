// Shared Docker Compose helpers for browser-use.
// Copied into each instance harness as _container.mjs (underscore helpers).
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const SERVICE = "dev";
export const PROJECT_DEFAULT = "swf-browser";
const PROJECT_NAME = /^[a-z0-9][a-z0-9_-]{0,40}$/;
const UP_TIMEOUT_MS = 300_000;

export function composeFile(env = process.env, fromUrl = import.meta.url) {
  if (env.SWF_CONTAINER_COMPOSE) {
    const file = resolve(env.SWF_CONTAINER_COMPOSE);
    if (!existsSync(file)) throw new Error(`compose file not found: ${file}`);
    return file;
  }
  const starts = [dirname(fileURLToPath(fromUrl)), process.cwd()];
  for (const start of starts) {
    let dir = resolve(start);
    for (let depth = 0; depth < 6; depth++) {
      const candidate = join(dir, "container", "compose.yaml");
      if (existsSync(candidate)) return candidate;
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  throw new Error("compose file not found. Set SWF_CONTAINER_COMPOSE to container/compose.yaml.");
}

export function projectName(env) {
  const name = env.SWF_CONTAINER_PROJECT ?? PROJECT_DEFAULT;
  if (!PROJECT_NAME.test(name)) throw new Error("SWF_CONTAINER_PROJECT must be a short lowercase token");
  return name;
}

export function run(args, env, cwd, timeoutMs = 45_000) {
  return new Promise((resolvePromise, reject) => {
    execFile("docker", args, { env, cwd, timeout: timeoutMs, maxBuffer: 2_000_000 }, (error, stdout, stderr) => {
      if (error) {
        error.stdout = String(stdout ?? "");
        error.stderr = String(stderr ?? "");
        reject(error);
        return;
      }
      resolvePromise({ stdout: String(stdout) });
    });
  });
}

export function childEnv(env, workspace, project) {
  return { ...env, SWF_ROOT: resolve(workspace), SWF_CONTAINER_PROJECT: project, HOME: "/tmp" };
}

/** Idempotent: build/start the side container. The factory calls this; operators do not. */
export async function ensureUp(env, workspace, file, project) {
  await run(
    ["compose", "-f", file, "-p", project, "up", "-d", "--build"],
    childEnv(env, workspace, project),
    dirname(file),
    UP_TIMEOUT_MS,
  );
}

export function failureText(error, { markerName, mountDir } = {}) {
  if (error?.code === "ENOENT") return "Docker is not available. Install Docker Desktop or Colima, then retry.";
  const blob = [error?.stderr, error?.stdout, error?.message].filter(Boolean).join("\n");
  if (/Cannot connect to the Docker|failed to connect to the docker API|Is the docker daemon running|docker daemon|error during connect|permission denied while trying to connect to the Docker/i.test(blob)) {
    return "Docker is not available. Start Docker Desktop or Colima, then retry.";
  }
  if (/executable file not found|chromium: not found/i.test(blob)) {
    return "Chromium is not in the dev image. The next tool call rebuilds; if this persists, check container/Dockerfile.";
  }
  if (markerName && mountDir && blob.includes(markerName) && /No such file or directory/i.test(blob)) {
    return `Marker ${mountDir}/${markerName} is missing in the mount.`;
  }
  if (/is not running|no container|service "dev" is not running/i.test(blob)) {
    return "The dev container failed to start. Check Docker on the host.";
  }
  const line = blob.split("\n").map((item) => item.trim()).filter(Boolean).at(-1) ?? "docker failed";
  return line.slice(0, 400);
}
