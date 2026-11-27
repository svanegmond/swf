// Stubs: ssh runs the remote command locally (stage) or answers as infra's swf-ci-deploy would (forced).
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

let root: string;
let source: string;
let sha: string;
let bin: string;

const script = (name: string, body: string) => {
  const file = join(bin, name);
  writeFileSync(file, `#!/bin/bash\nset -eu\n${body}\n`);
  chmodSync(file, 0o755);
  return file;
};

/** Each status the leg posted, parsed from the stub curl's log. */
const statuses = () =>
  existsSync(join(root, "status.log"))
    ? readFileSync(join(root, "status.log"), "utf8").trim().split("\n").map((line) => JSON.parse(line) as { state: string; context: string; description: string })
    : [];

const leg = (env: Record<string, string>) =>
  spawnSync("bash", [join(source, "deploy/leg.sh")], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      HOME: root,
      SOURCE_DIR: source,
      GITHUB_SERVER_URL: "http://forge.invalid",
      GITHUB_REPOSITORY: "svanegmond/swf",
      GITHUB_RUN_NUMBER: "7",
      STATUS_TOKEN: "status-token",
      FAKE_KEY: Buffer.from("not a key").toString("base64"),
      LEG_SHA: sha,
      LEG_REASON: "main",
      LEG_SECRET: "FAKE_KEY",
      ...env,
    },
  });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "swf-leg-"));
  source = join(root, "source");
  bin = join(root, "bin");
  for (const path of [source, bin]) mkdirSync(path);
  cpSync(resolve("deploy"), join(source, "deploy"), { recursive: true });
  execFileSync("git", ["init", "-q", source]);
  execFileSync("git", ["-C", source, "add", "."]);
  execFileSync("git", ["-C", source, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "source"]);
  sha = execFileSync("git", ["-C", source, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  // Status posts carry -d; the health probe does not. Revision matches LEG_SHA by default.
  script(
    "curl",
    `prev=""\nfor arg; do [[ "$prev" == -d ]] && printf '%s\\n' "$arg" >> "${root}/status.log"; prev=$arg; done\nprintf '{"ok":true,"revision":"%s"}\\n' "${sha}"`,
  );
  script("timeout", "exit 0");
  script("flock", "exit 0");
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

it("stage: installs the pushed SHA, removes stale checkout metadata, and posts success", () => {
  const stageRoot = join(root, "gitnorth-deploy");
  const stage = join(stageRoot, `svanegmond-swf-${sha}`);
  const app = join(root, "app");
  mkdirSync(stageRoot, { recursive: true });
  mkdirSync(join(app, ".git"), { recursive: true });
  script("ssh", `exec bash -c "\${!#}"`);
  script("rsync", `args=()\nfor arg; do args+=("\${arg/gitnorth-deploy@hotblack:/}"); done\nexec /usr/bin/rsync "\${args[@]}"`);
  script("sudo", 'exec "$@"');
  script("npm", "exit 0");
  const priv = script(
    "priv",
    `case "$1" in\nprogram-install)\n  rev="$2"\n  exec /usr/bin/rsync -a --delete "${stageRoot}/svanegmond-swf-\${rev}/" "${app}/"\n  ;;\ninstance-ensure) echo "$*" >> "${root}/units.log";;\n*) echo "denied command: $1" >&2; exit 1;;\nesac`,
  );
  const result = leg({
    LEG_ID: "hotblack-main", LEG_DECISION: "deploy", LEG_KIND: "stage", LEG_TARGET: "gitnorth-deploy@hotblack",
    LEG_INSTANCE: "main", LEG_PROBE_URL: "http://hotblack/api/health", LEG_PROBE_HOST: "swf.hotblack.gg.home",
    REMOTE_STAGE: stage, APP_DIR: app, PRIV: priv, DEPLOY_USER: "fake",
  });
  expect(result.status, result.stdout + result.stderr).toBe(0);
  expect(readFileSync(join(app, "REVISION"), "utf8").trim()).toBe(sha);
  expect(existsSync(join(app, ".git"))).toBe(false);
  expect(existsSync(join(app, ".swf-immutable"))).toBe(true);
  expect(readFileSync(join(root, "units.log"), "utf8").trim().split("\n")).toEqual(["instance-ensure main"]);
  expect(statuses()).toEqual([{ state: "success", context: "deploy/hotblack-main", description: `deployed ${sha.slice(0, 7)} to swf@main`, target_url: "http://forge.invalid/svanegmond/swf/actions/runs/7" }]);
});

it("stage: install-program refuses an invalid staged revision before touching the program tree", () => {
  const app = join(root, "app");
  const stage = join(root, `svanegmond-swf-${"b".repeat(40)}`);
  mkdirSync(stage, { recursive: true });
  mkdirSync(join(app, ".git"), { recursive: true });
  writeFileSync(join(stage, "REVISION"), "invalid\n");
  const result = spawnSync("bash", [join(source, "deploy/install-program.sh")], {
    encoding: "utf8",
    env: { ...process.env, CI: "true", SOURCE_DIR: stage, APP_DIR: app, PRIV: script("priv", "exit 0"), SWF_INSTANCE: "main", PROBE_URL: "http://x/api/health" },
  });
  expect(result.status).not.toBe(0);
  expect(result.stdout).toContain("invalid source REVISION");
  expect(existsSync(join(app, ".git"))).toBe(true);
});

it("stage: install-program fails when /api/health is ok but revision does not match", () => {
  const stageRoot = join(root, "gitnorth-deploy");
  const stage = join(stageRoot, `svanegmond-swf-${sha}`);
  const app = join(root, "app");
  mkdirSync(stage, { recursive: true });
  cpSync(join(source, "deploy"), join(stage, "deploy"), { recursive: true });
  writeFileSync(join(stage, "REVISION"), `${sha}\n`);
  script("curl", `printf '{"ok":true,"revision":"%s"}\\n' "${"a".repeat(40)}"`);
  script("flock", "exit 0");
  script("sleep", "exit 0");
  script("sudo", 'exec "$@"');
  script("npm", "exit 0");
  const priv = script("priv", `case "$1" in\nprogram-install|instance-ensure) exit 0;;\n*) exit 1;;\nesac`);
  const result = spawnSync("bash", [join(stage, "deploy/install-program.sh")], {
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${bin}:${process.env.PATH}`,
      CI: "true",
      SOURCE_DIR: stage,
      APP_DIR: app,
      PRIV: priv,
      SWF_INSTANCE: "main",
      PROBE_URL: "http://x/api/health",
    },
  });
  expect(result.status).not.toBe(0);
  expect(result.stdout).toContain("need ok:true and revision:");
});

it("forced: sends only the verb and SHA, probes with the SHA, and reports a stopped unit as left stopped", () => {
  script("ssh", `echo "\${!#}" >> "${root}/remote.log"\ncase "\${!#}" in\ndeploy*) echo "swf-ci-deploy: result=installed revision=${"$"}{LEG_SHA} unit=$UNIT";;\nprobe*) exit 0;;\nesac`);
  const base = {
    LEG_ID: "milliways-laneway", LEG_DECISION: "deploy", LEG_KIND: "forced", LEG_TARGET: "gitnorth-deploy@milliways",
    LEG_INSTANCE: "laneway", LEG_PROBE_URL: "http://127.0.0.1:4900/api/health", LEG_PROBE_HOST: "",
  };
  expect(leg({ ...base, UNIT: "active" }).status).toBe(0);
  expect(leg({ ...base, UNIT: "inactive" }).status).toBe(0);
  expect(readFileSync(join(root, "remote.log"), "utf8").trim().split("\n")).toEqual([`deploy ${sha}`, `probe ${4900} ${sha}`, `deploy ${sha}`]);
  expect(statuses().map((s) => [s.state, s.description])).toEqual([
    ["success", `deployed ${sha.slice(0, 7)}; swf@laneway healthy`],
    ["success", `deployed ${sha.slice(0, 7)}; swf@laneway not running, left stopped`],
  ]);
});

it("forced: ssh that cannot connect posts error, a failed install or probe posts failure, and each leg exits 1", () => {
  const base = {
    LEG_ID: "white-unlimiter", LEG_DECISION: "deploy", LEG_KIND: "forced", LEG_TARGET: "svanegmond@white",
    LEG_INSTANCE: "unlimiter", LEG_PROBE_URL: "http://127.0.0.1:65534/api/health", LEG_PROBE_HOST: "",
  };
  script("ssh", "exit 255");
  expect(leg(base).status).toBe(1);
  script("ssh", `case "\${!#}" in deploy*) exit 2;; esac`);
  expect(leg(base).status).toBe(1);
  script("ssh", `case "\${!#}" in\ndeploy*) echo "swf-ci-deploy: result=installed revision=x unit=active";;\nprobe*) exit 2;;\nesac`);
  expect(leg(base).status).toBe(1);
  script("ssh", "exit 0");
  expect(leg(base).status).toBe(1);
  script("timeout", "exit 1");
  expect(leg(base).status).toBe(1);
  expect(statuses().map((s) => [s.state, s.description])).toEqual([
    ["error", "ssh to svanegmond@white failed during install"],
    ["failure", "install failed (exit 2)"],
    ["failure", "health probe failed (exit 2)"],
    ["failure", "install printed no result line"],
    ["error", "white:22 unreachable from this runner"],
  ]);
});

it("posts error for a missing secret or a planned error, and nothing for a held installation", () => {
  const base = { LEG_ID: "white-unlimiter", LEG_KIND: "forced", LEG_TARGET: "svanegmond@white", LEG_INSTANCE: "unlimiter" };
  script("ssh", "exit 99");
  expect(leg({ ...base, LEG_DECISION: "deploy", LEG_SECRET: "NOT_SET" }).status).toBe(1);
  expect(leg({ ...base, LEG_DECISION: "error", LEG_REASON: "unknown hook nope" }).status).toBe(1);
  const held = leg({ ...base, LEG_DECISION: "skip", LEG_REASON: "held in the registry (enabled: false)" });
  expect(held.status).toBe(0);
  expect(held.stdout).toContain("skipped (held in the registry (enabled: false))");
  expect(statuses().map((s) => [s.state, s.description])).toEqual([
    ["error", "secret NOT_SET is not set"],
    ["error", "unknown hook nope"],
  ]);
});
