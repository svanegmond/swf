import { startApp } from "./app.ts";
import { lockDumpable } from "./dumpable.ts";
import { credentialLocksReleased } from "./credential-store.ts";
import { bindHostFromEnv } from "./security.ts";
import { makePaths, PORT, readInstance } from "./paths.ts";

// Anthropic prompt cache: 1 hour instead of ~5 minutes, so the stable prefix survives a pause in the conversation.
process.env.PI_CACHE_RETENTION ??= "long";

// First thing: before any shell exists, take /proc/<pid>/environ out of reach of same-user agent shells.
const dumpable = lockDumpable();
if (dumpable === "missing") console.warn("[swf] dumpable addon not built (npm run build:dumpable): agent shells can read this process's environment via /proc");

const host = bindHostFromEnv();
const paths = makePaths();
const port = process.env.PORT ? PORT : (readInstance(paths).port ?? PORT);
const app = await startApp({ paths, port, host });
console.log(`[swf] listening on http://${host?.includes(":") ? `[${host}]` : (host ?? "localhost")}:${app.port} workspace=${paths.workspace} providers=${app.factory.providers.map((p) => `${p.provider}:${p.source}`).join(",")}`);

app.factory.harness.closed.then((end) => {
  if (end.kind === "failed") {
    console.error("[swf] harness failed, exiting", end.error);
    process.exit(1);
  }
});

let stopping = false;
async function stop(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  console.log(`[swf] ${signal}, shutting down`);
  await app.close();
  await credentialLocksReleased();
  process.exit(0);
}
process.on("SIGINT", () => void stop("SIGINT"));
process.on("SIGTERM", () => void stop("SIGTERM"));
