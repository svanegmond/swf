// Decides each installation for one CI run. Rules come from infra's registry; a registry entry can only name a
// hook or probe in deploy/hooks.json, never supply a command.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

type Decision = "deploy" | "skip" | "error";
type Wave = "desk" | "fleet";

interface Hook {
  host: string;
  kind: "stage" | "forced";
  target: string;
  secret: string;
  instance: string;
}
interface Probe {
  url: string;
  host?: string;
}
export interface Catalog {
  hooks: Record<string, Hook>;
  probes: Record<string, Probe>;
}
interface Rule {
  branch: string;
  required_checks: string[];
  enabled: boolean;
}
interface Installation extends Partial<Rule> {
  id: string;
  host: string;
  hook: string;
  probe: string;
}
interface Registry {
  defaults: Rule;
  installations: Installation[];
}
export interface Facts {
  ref: string;
  sha: string;
  /** Result of each job this run already finished, keyed by job id (`success`, `failure`, `skipped`, ...). */
  checks: Record<string, string>;
}

/** One matrix leg. Flat strings, because each field becomes a workflow env value. Hook fields are empty unless decision is deploy. */
export interface Leg {
  id: string;
  decision: Decision;
  reason: string;
  sha: string;
  kind: string;
  target: string;
  secret: string;
  instance: string;
  probe_url: string;
  probe_host: string;
  wave: Wave | "";
}

export interface PlanMatrices {
  desk: { include: Leg[] };
  fleet: { include: Leg[] };
}

const LOOPBACK_PROBE = /^http:\/\/127\.0\.0\.1:\d{2,5}\/api\/health$/;

function leg(id: string, sha: string, decision: Decision, reason: string, wave: Wave | "" = ""): Leg {
  return {
    id,
    decision,
    reason,
    sha,
    kind: "",
    target: "",
    secret: "",
    instance: "",
    probe_url: "",
    probe_host: "",
    wave,
  };
}

function waveFor(kind: Hook["kind"]): Wave {
  switch (kind) {
    case "stage":
      return "desk";
    case "forced":
      return "fleet";
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}

/** Split planned legs into desk (stage / host canary) then fleet (forced) matrices for CI. */
export function matrices(legs: Leg[]): PlanMatrices {
  const desk = legs.filter((l) => l.wave === "desk");
  const fleet = legs.filter((l) => l.wave === "fleet");
  // Legs that never resolved a hook have no wave; keep them on desk so the error still posts.
  const orphan = legs.filter((l) => l.wave === "");
  return { desk: { include: [...desk, ...orphan] }, fleet: { include: fleet } };
}

export function plan(registry: Registry, catalog: Catalog, facts: Facts): Leg[] {
  if (!/^[0-9a-f]{40}$/.test(facts.sha)) throw new Error(`not a full commit SHA: ${JSON.stringify(facts.sha)}`);
  return registry.installations.map((entry) => {
    const rule: Rule = { ...registry.defaults, ...entry };
    const hook = Object.hasOwn(catalog.hooks, entry.hook) ? catalog.hooks[entry.hook] : undefined;
    const probe = Object.hasOwn(catalog.probes, entry.probe) ? catalog.probes[entry.probe] : undefined;
    if (!hook) return leg(entry.id, facts.sha, "error", `unknown hook ${entry.hook}`);
    if (!probe) return leg(entry.id, facts.sha, "error", `unknown probe ${entry.probe}`, waveFor(hook.kind));
    if (hook.host !== entry.host) {
      return leg(entry.id, facts.sha, "error", `hook ${entry.hook} serves ${hook.host}, not ${entry.host}`, waveFor(hook.kind));
    }
    if (hook.kind === "forced" && (probe.host || !LOOPBACK_PROBE.test(probe.url))) {
      return leg(entry.id, facts.sha, "error", `forced hook ${entry.hook} needs a loopback probe, got ${entry.probe}`, waveFor(hook.kind));
    }
    const wave = waveFor(hook.kind);
    const unknown = rule.required_checks.filter((check) => !Object.hasOwn(facts.checks, check));
    if (unknown.length) {
      return leg(entry.id, facts.sha, "error", `required checks not in this run: ${unknown.join(", ")}`, wave);
    }
    if (!rule.enabled) return leg(entry.id, facts.sha, "skip", "held in the registry (enabled: false)", wave);
    if (facts.ref !== `refs/heads/${rule.branch}`) {
      return leg(entry.id, facts.sha, "skip", `ref ${facts.ref} is not ${rule.branch}`, wave);
    }
    const unmet = rule.required_checks.filter((check) => facts.checks[check] !== "success");
    if (unmet.length) {
      return leg(entry.id, facts.sha, "skip", `required checks not passed: ${unmet.join(", ")}`, wave);
    }
    const reason = `deploy ${rule.branch} at ${facts.sha.slice(0, 7)}`;
    return {
      ...leg(entry.id, facts.sha, "deploy", reason, wave),
      kind: hook.kind,
      target: hook.target,
      secret: hook.secret,
      instance: hook.instance,
      probe_url: probe.url,
      probe_host: probe.host ?? "",
    };
  });
}

/** `toJSON(needs)` is `{ job: { result, outputs } }`. */
export function checksFromNeeds(needs: Record<string, { result: string }>): Record<string, string> {
  return Object.fromEntries(Object.entries(needs).map(([job, { result }]) => [job, result]));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [registryPath] = process.argv.slice(2);
  if (!registryPath) throw new Error("usage: node deploy/plan.ts REGISTRY.json");
  const registry = JSON.parse(readFileSync(registryPath, "utf8")) as Registry;
  const catalog = JSON.parse(readFileSync(new URL("./hooks.json", import.meta.url), "utf8")) as Catalog;
  const legs = plan(registry, catalog, {
    ref: process.env.DEPLOY_REF ?? "",
    sha: process.env.DEPLOY_SHA ?? "",
    checks: checksFromNeeds(JSON.parse(process.env.DEPLOY_NEEDS || "{}")),
  });
  for (const l of legs) console.error(`${l.id}: ${l.decision}/${l.wave || "-"} (${l.reason})`);
  const out = matrices(legs);
  console.log(JSON.stringify(out));
}
