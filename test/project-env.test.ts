import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { afterEach, describe, expect, it } from "vitest";
import { ConfigStore } from "../server/config.ts";
import { parseProjectEnvAllow } from "../server/project-env-allow.ts";
import { ProjectExecutionEnv } from "../server/project-env.ts";
import { PROJECT_ENV_ALLOW_VAR } from "../shared/shell-env.ts";

const saved: Record<string, string | undefined> = {};

afterEach(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  for (const key of Object.keys(saved)) delete saved[key];
});

function hold(key: string, value: string | undefined): void {
  if (!(key in saved)) saved[key] = process.env[key];
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
}

const WATCHED = [
  "PATH",
  "LC_ALL",
  "GIT_AUTHOR_NAME",
  "HUB_PG_ENV_FILE",
  "BEADS_DIR",
  "npm_config_cache",
  "npm_config__authToken",
  "npm_config_foo",
  "NODE_OPTIONS",
  "NODE_AUTH_TOKEN",
  "GIT_ASKPASS",
  "HUB_EGRESS_KEY",
  "GITNORTH_API_KEY",
  "SWF_KEY",
  "SWF_EGRESS_KEY",
  "GBRAIN_MCP_KEY",
  "NOT_ON_THE_ALLOWLIST",
  "ONLY_CHILD",
  PROJECT_ENV_ALLOW_VAR,
] as const;

type ChildReport = { present: Record<string, boolean>; values: Record<string, string | null> };

async function bashChild(options: { inheritEnv?: boolean; env?: Record<string, string>; passThrough?: readonly string[] }): Promise<ChildReport> {
  const cwd = mkdtempSync(join(tmpdir(), "swf-project-env-"));
  const env = new ProjectExecutionEnv({ cwd, passThrough: () => options.passThrough ?? [] });
  const keys = JSON.stringify(WATCHED);
  const program = [
    `const keys=${keys};`,
    "const present={}; const values={};",
    "for (const key of keys) { present[key]=Object.hasOwn(process.env,key); values[key]=process.env[key]??null; }",
    "process.stdout.write(JSON.stringify({present,values}));",
  ].join("");
  let output = "";
  const result = await env.exec(
    ["node", "-e", program] as const,
    {
      inheritEnv: options.inheritEnv,
      env: options.env,
      onOutput: (text, _context, info) => {
        if (info.stream === "stdout") output += text;
      },
    },
    BACKGROUND_CONTEXT,
  );
  if (!result.ok) throw new Error(result.error.message);
  if (result.value.exitCode !== 0) throw new Error(`bash child exited ${result.value.exitCode}: ${output}`);
  return JSON.parse(output) as ChildReport;
}

describe("project bash env", () => {
  it("omits host secrets from the child coding-tools bash would start", async () => {
    hold("LC_ALL", "C.UTF-8");
    hold("GIT_AUTHOR_NAME", "Ada");
    hold("HUB_PG_ENV_FILE", "/etc/hub/pg.env");
    hold("BEADS_DIR", "/var/lib/swf/main/.beads");
    hold("npm_config_cache", "/tmp/npm-cache");
    hold("npm_config__authToken", "registry-token");
    hold("NODE_OPTIONS", "--disable-warning=ExperimentalWarning");
    hold("NODE_AUTH_TOKEN", "node-auth-token");
    hold("GIT_ASKPASS", "/tmp/askpass");
    hold("HUB_EGRESS_KEY", "hub-egress-key");
    hold("GITNORTH_API_KEY", "gitnorth-key");
    hold("SWF_KEY", "swf-key");
    hold("SWF_EGRESS_KEY", "egress-key");
    hold("GBRAIN_MCP_KEY", "mcp-key");
    hold("NOT_ON_THE_ALLOWLIST", "nope");
    const report = await bashChild({ inheritEnv: true, env: {} });
    expect(report.values.PATH).toBe(process.env.PATH);
    expect(report.values.LC_ALL).toBe("C.UTF-8");
    expect(report.values.GIT_AUTHOR_NAME).toBe("Ada");
    expect(report.values.HUB_PG_ENV_FILE).toBe("/etc/hub/pg.env");
    expect(report.values.BEADS_DIR).toBe("/var/lib/swf/main/.beads");
    expect(report.values.npm_config_cache).toBe("/tmp/npm-cache");
    expect(report.values.NODE_OPTIONS).toBe("--disable-warning=ExperimentalWarning");
    expect(report.present.npm_config__authToken).toBe(false);
    expect(report.present.npm_config_foo).toBe(false);
    expect(report.present.NODE_AUTH_TOKEN).toBe(false);
    expect(report.present.GIT_ASKPASS).toBe(false);
    expect(report.present.HUB_EGRESS_KEY).toBe(false);
    expect(report.present.GITNORTH_API_KEY).toBe(false);
    expect(report.present.SWF_KEY).toBe(false);
    expect(report.present.SWF_EGRESS_KEY).toBe(false);
    expect(report.present.GBRAIN_MCP_KEY).toBe(false);
    expect(report.present.NOT_ON_THE_ALLOWLIST).toBe(false);
  });

  it("copies a host SWF_PROJECT_ENV_ALLOW name into the child", async () => {
    hold("GITNORTH_API_KEY", "gitnorth-key");
    hold("HUB_EGRESS_KEY", "hub-egress-key");
    const allow = parseProjectEnvAllow({ [PROJECT_ENV_ALLOW_VAR]: "GITNORTH_API_KEY" });
    expect(allow).toEqual(["GITNORTH_API_KEY"]);
    const report = await bashChild({ inheritEnv: true, env: { ONLY_CHILD: "from-command" }, passThrough: allow });
    expect(report.values.GITNORTH_API_KEY).toBe("gitnorth-key");
    expect(report.present.HUB_EGRESS_KEY).toBe(false);
    expect(report.values.ONLY_CHILD).toBe("from-command");
  });

  it("never copies SWF_PROJECT_ENV_ALLOW into the child", async () => {
    hold(PROJECT_ENV_ALLOW_VAR, "GITNORTH_API_KEY");
    const report = await bashChild({ inheritEnv: true, passThrough: parseProjectEnvAllow({ [PROJECT_ENV_ALLOW_VAR]: "GITNORTH_API_KEY" }) });
    expect(report.present[PROJECT_ENV_ALLOW_VAR]).toBe(false);
  });

  it("rejects shellPassThrough in settings", () => {
    const store = new ConfigStore(join(mkdtempSync(join(tmpdir(), "swf-shell-pass-")), ".swf"));
    store.ensureFiles();
    expect(() => store.apply("settings", "set", "shellPassThrough", ["GITNORTH_API_KEY"])).toThrow(/rejected/);
  });
});