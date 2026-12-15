import type { WorkspaceEntry } from "../../../shared/protocol.ts";
import { isSelectedFile, type ViewerSelection } from "../viewer/model.ts";
import { entriesInScope, type TreeScope } from "./scope.ts";

/** Path to the modified time of the version last viewed. */
export type LastSeen = Record<string, number>;

/** Modified times for files (pages index, reads, writes). Listing does not provide these. */
type FileMtimes = Record<string, number>;

export function fileMtime(mtimes: FileMtimes, path: string): number | undefined {
  return mtimes[path];
}

/** A file is unread when it changed after the version last viewed. The open file never counts: viewing it marks it seen. */
export function isUnread(lastSeen: LastSeen, mtimes: FileMtimes, entry: WorkspaceEntry, selection: ViewerSelection): boolean {
  if (entry.kind !== "file") return false;
  const mtimeMs = mtimes[entry.path];
  if (mtimeMs === undefined) return false;
  return (lastSeen[entry.path] ?? 0) < mtimeMs && !isSelectedFile(selection, entry.path);
}

/** How many files in the scope are unread: the Files header's unread pill and the strip's dot. */
export function unreadCountInScope(lastSeen: LastSeen, mtimes: FileMtimes, entries: readonly WorkspaceEntry[], scope: TreeScope, selection: ViewerSelection): number {
  return entriesInScope(entries, scope).filter((entry) => isUnread(lastSeen, mtimes, entry, selection)).length;
}

/** Merge unread clears for files in `scope` into `lastSeen`. Other paths stay as they were. */
export function markSeenInScope(lastSeen: LastSeen, mtimes: FileMtimes, entries: readonly WorkspaceEntry[], scope: TreeScope): LastSeen {
  const next = { ...lastSeen };
  for (const entry of entriesInScope(entries, scope)) {
    if (entry.kind !== "file") continue;
    const mtimeMs = mtimes[entry.path];
    if (mtimeMs !== undefined) next[entry.path] = mtimeMs;
  }
  return next;
}

/**
 * What counts as already seen when file mtimes arrive, so only later changes show a dot.
 * First ever visit: every listed file. A later visit, on the first listing of the session: files never recorded before.
 * After that: nothing, so a file that appears mid-session stays unread.
 */
function baselineSeen(
  lastSeen: LastSeen,
  paths: readonly string[],
  mtimes: FileMtimes,
  mode: { firstVisit: boolean; baselined: boolean },
): { lastSeen: LastSeen; changed: boolean } {
  if (mode.firstVisit) {
    const seeded: LastSeen = {};
    for (const path of paths) {
      const mtimeMs = mtimes[path];
      if (mtimeMs !== undefined) seeded[path] = mtimeMs;
    }
    return { lastSeen: seeded, changed: Object.keys(seeded).length > 0 };
  }
  if (mode.baselined) return { lastSeen, changed: false };
  let next: LastSeen | undefined;
  for (const path of paths) {
    if (lastSeen[path] !== undefined) continue;
    const mtimeMs = mtimes[path];
    if (mtimeMs === undefined) continue;
    next ??= { ...lastSeen };
    next[path] = mtimeMs;
  }
  return { lastSeen: next ?? lastSeen, changed: next !== undefined };
}

/**
 * Mtimes from a pages index. A truncated index updates those rows and leaves the seen baseline alone,
 * so a partial list is not treated as every page.
 */
export function pageIndexFromRows(
  lastSeen: LastSeen,
  fileMtimes: FileMtimes,
  rows: readonly { path: string; mtimeMs: number }[],
  truncated: boolean,
  mode: { firstVisit: boolean; baselined: boolean },
): { fileMtimes: FileMtimes; lastSeen: LastSeen; seenBaseline: boolean; changed: boolean } {
  const nextMtimes = { ...fileMtimes };
  for (const row of rows) nextMtimes[`pages/${row.path}`] = row.mtimeMs;
  if (truncated) return { fileMtimes: nextMtimes, lastSeen, seenBaseline: mode.baselined, changed: false };
  const baseline = baselineSeen(
    lastSeen,
    rows.map((row) => `pages/${row.path}`),
    nextMtimes,
    mode,
  );
  return { fileMtimes: nextMtimes, lastSeen: baseline.lastSeen, seenBaseline: true, changed: baseline.changed };
}