import { Collections } from "./collections.ts";
import { ConfigStore } from "./config.ts";
import { moduleHost, type HarnessTarget } from "./harness-dir.ts";
import { InputCaptures } from "./input-captures.ts";
import { HostRegistry } from "./host.ts";
import { Operations } from "./operations.ts";
import { makePaths } from "./paths.ts";

const notRunningError = (what: string) => new Error(`${what} needs a running factory; the reload check does not run it`);

/** A stand-in for a live object: a property not in `known` reads as another stand-in, and calling or awaiting one throws. */
function notRunning(what: string, known: Record<string, unknown> = {}): never {
  return new Proxy(() => {}, {
    get: (_target, property) => {
      if (property === "then" || typeof property === "symbol") return undefined;
      return Object.hasOwn(known, property) ? known[property] : notRunning(`${what}.${property}`);
    },
    apply: () => {
      throw notRunningError(what);
    },
    construct: () => {
      throw notRunningError(what);
    },
  }) as never;
}

/**
 * What a dry-load loads into. Registration runs the same code boot does (HostRegistry: routes under /x/;
 * Operations: operation names), and the table starts with the running factory's built-in names, so a module that only
 * needs a host to register itself, or reads the host's live objects without calling them, loads here exactly when it
 * loads at boot. Anything that needs the running factory is refused when called.
 */
export function dryLoadTarget(workspace: string, builtInOperations: readonly string[]): HarnessTarget {
  // each name may end in a ! when destructive, which a collection's declaration is checked against
  const known = builtInOperations.map((entry) => {
    const destructive = entry.endsWith("!");
    return { name: destructive ? entry.slice(0, -1) : entry, ...(destructive ? { destructive: true as const } : {}) };
  });
  const refuse = (what: string) => () => {
    throw notRunningError(what);
  };
  const registry = new HostRegistry();
  const operations = new Operations(refuse("operations"));
  operations.add("built in", known.map((row) => ({ ...row, description: "", args: {}, run: refuse(row.name) })));
  const paths = makePaths(workspace);
  const collections = new Collections(operations, workspace);
  return {
    host: moduleHost({
      harness: notRunning("harness", { observeCommits: () => {} }),
      root: () => notRunning("root"),
      store: new ConfigStore(paths.swfDir),
      paths,
      captures: new InputCaptures(refuse("captures with saveTo")),
      collections,
      operations,
      route: (method, path, handler) => registry.route(method, path, handler),
      onClose: () => {},
    }),
    operations,
    collections,
  };
}
