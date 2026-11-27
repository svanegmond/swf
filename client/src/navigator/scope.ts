import type { WorkspaceEntry } from "../../../shared/protocol.ts";

/** The whole workspace, or the `pages` folder. */
export type TreeScope = "files" | "pages";

/** A folder scope keeps the folder and everything under it. It does not see selection. */
export function entriesInScope(entries: readonly WorkspaceEntry[], scope: TreeScope): readonly WorkspaceEntry[] {
  if (scope === "files") return entries;
  return entries.filter((entry) => entry.path === scope || entry.path.startsWith(`${scope}/`));
}
