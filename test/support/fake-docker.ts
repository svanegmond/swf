import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** What `docker` prints when no daemon answers, in the wording of each CLI generation. */
export const DAEMON_DOWN: Record<string, string> = {
  "Docker 20 to 28": "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?",
  "Docker 29": "failed to connect to the docker API at unix:///var/run/docker.sock; check if the path is correct and if the daemon is running: dial unix /var/run/docker.sock: connect: no such file or directory",
};

/** A `docker` that fails with the given stderr, put first on PATH, so a test sees the same failure on every machine. */
export function withFakeDocker<T>(stderr: string, run: (env: NodeJS.ProcessEnv) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "swf-fake-docker-"));
  const script = join(dir, "docker");
  writeFileSync(script, `#!/bin/sh\ncat >&2 <<'STDERR'\n${stderr}\nSTDERR\nexit 1\n`);
  chmodSync(script, 0o755);
  return run({ ...process.env, PATH: `${dir}:${process.env.PATH ?? ""}` }).finally(() => rmSync(dir, { recursive: true, force: true }));
}
