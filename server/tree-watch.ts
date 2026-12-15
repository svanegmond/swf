import { existsSync, watch, type FSWatcher } from "node:fs";

/** How long a burst of file events settles before one change is reported. */
export const SETTLE_MS = 80;
/** Node's recursive watcher can lose a file after an atomic rename replaced it; a stat-only poll is the safety net. */
const POLL_MS = 700;

/**
 * Watch a directory tree and call `emit` once for every settled burst of file events. `dirty` is a cheap stat-only check
 * the poll runs every {@link POLL_MS}: it says whether something changed that the watcher missed. A missing directory is
 * left to the poll alone. Pages and collections share this one watcher.
 */
export function watchTree(dir: string, options: { recursive?: boolean; dirty(): boolean; emit(): void }): { stop(): void } {
  let timer: NodeJS.Timeout | undefined;
  let watcher: FSWatcher | undefined;
  if (existsSync(dir)) {
    watcher = watch(dir, { recursive: options.recursive ?? true }, () => {
      clearTimeout(timer);
      timer = setTimeout(options.emit, SETTLE_MS);
    });
    watcher.on("error", () => {});
  }
  const poll = setInterval(() => {
    if (options.dirty()) options.emit();
  }, POLL_MS);
  poll.unref();
  return {
    stop() {
      clearTimeout(timer);
      clearInterval(poll);
      watcher?.close();
    },
  };
}
