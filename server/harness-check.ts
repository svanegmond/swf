// Dry-load a workspace's harness_engineering/ the way boot does, in a throwaway process. Exit 1 lists every module that would fail to load.
import { loadHarnessDir } from "./harness-dir.ts";
import { dryLoadTarget } from "./harness-check-host.ts";

const [dir, workspace, builtInOperations, builtInExtensions] = process.argv.slice(2);
if (builtInExtensions === undefined) {
  console.error(
    "usage: harness-check.ts <harness_engineering dir> <workspace> <the running factory's built-in operations, comma-separated, each name, with a ! when destructive> <its built-in extensions as JSON [{ name, tools: [{ name }] }]>",
  );
  process.exit(2);
}
const target = dryLoadTarget(workspace, builtInOperations.split(",").filter(Boolean));
const { errors } = await loadHarnessDir(dir, workspace, JSON.parse(builtInExtensions), target);
for (const error of errors) console.error(`${error.file}: ${error.message}`);
process.exit(errors.length ? 1 : 0);
