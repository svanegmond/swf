// Typecheck every project at once. Exits non-zero when any fails, with every project's output.
// The client builds against shared/ as a project reference, so `tsc -b` checks shared/ first and the client's rootDir
// (client/src) makes an import from server/ a compile error. harness_engineering/ and integrations/ get their own
// rootDir-scoped projects for the same reason: a tier-1 module importing server/ pulls in a file outside rootDir
// and fails with TS6059.
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const tsc = join(root, "node_modules", "typescript", "bin", "tsc");
const runs = [
  ["--noEmit", "-p", "tsconfig.json"],
  ["-b", "client/tsconfig.json"],
  ["--noEmit", "-p", "harness_engineering/tsconfig.json"],
  ["--noEmit", "-p", "integrations/tsconfig.json"],
];

const codes = await Promise.all(
  runs.map(
    (args) =>
      new Promise((resolve) => {
        const child = spawn(process.execPath, [tsc, ...args], { cwd: root, stdio: "inherit" });
        child.once("exit", (code) => resolve(code ?? 1));
      }),
  ),
);
process.exit(codes.every((code) => code === 0) ? 0 : 1);
