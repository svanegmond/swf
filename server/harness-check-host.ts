import { ConfigStore } from "./config.ts";
import type { HarnessTarget } from "./harness-dir.ts";
import { hostFiles } from "./host-files.ts";
import { namedCredentials } from "./credential-store.ts";
import { InputCaptures } from "./input-captures.ts";
import { HostRegistry } from "./host.ts";
import { Operations } from "./operations.ts";
import { makePaths } from "./paths.ts";

/**
 * What a dry-load loads into. Registration runs the same code boot does (HostRegistry: routes under /x/;
 * Operations: operation names), and the table starts with the running factory's built-in names, so a module that only
 * needs a host to register itself loads here exactly when it loads at boot. Anything that needs the running factory is
 * refused when called.
 */
export function dryLoadTarget(workspace: string, builtInOperations: readonly string[]): HarnessTarget {
  const notRunning = (what: string) => () => {
    throw new Error(`${what} needs a running factory; the reload check does not run it`);
  };
  const registry = new HostRegistry();
  const operations = new Operations(notRunning("operations"));
  operations.add("built in", builtInOperations.map((name) => ({ name, description: "", args: {}, run: notRunning(name) })));
  const captures = new InputCaptures(notRunning("captures with saveTo"));
  const paths = makePaths(workspace);
  return {
    host: {
      harness: { observeCommits: () => {}, snapshot: notRunning("harness.snapshot"), commit: notRunning("harness.commit") } as unknown as HarnessTarget["host"]["harness"],
      root: undefined as unknown as HarnessTarget["host"]["root"],
      store: new ConfigStore(paths.swfDir),
      paths,
      context: undefined as unknown as HarnessTarget["host"]["context"],
      files: hostFiles(workspace),
      captures: { add: (capture) => captures.add(capture), take: (name) => captures.take(name) },
      route: (method, path, handler) => registry.route(method, path, handler),
      onReport: () => {},
      onClose: () => {},
      env: process.env,
      credentials: namedCredentials(process.env, workspace),
    },
    operations,
  };
}
