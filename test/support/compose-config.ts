import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

const repo = join(import.meta.dirname, "..", "..");

export interface ComposeService {
  read_only?: boolean;
  mem_limit?: string;
  memswap_limit?: string;
  extra_hosts?: string[];
  tmpfs?: string[];
  volumes?: (string | { type?: string; source?: string; target?: string })[];
}

/** container/compose.yaml parsed as written: no interpolation, no docker CLI. */
export function composeServices(): Record<string, ComposeService> {
  return parse(readFileSync(join(repo, "container", "compose.yaml"), "utf8")).services;
}

/** A volume entry in short (`source:target[:mode]`) or long syntax, as `{ source, target }`. */
export function volumeEnds(volume: string | { source?: string; target?: string }): { source?: string; target?: string } {
  if (typeof volume !== "string") return { source: volume.source, target: volume.target };
  const match = /^(.*):([^:]+?)(?::[a-z,]+)?$/.exec(volume);
  return { source: match?.[1], target: match?.[2] };
}

/** Every dependency name the factory package declares, in every section. */
export function packageDependencyNames(): string[] {
  const pkg = JSON.parse(readFileSync(join(repo, "package.json"), "utf8")) as Record<string, Record<string, string> | undefined>;
  return ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"].flatMap((section) => Object.keys(pkg[section] ?? {}));
}
