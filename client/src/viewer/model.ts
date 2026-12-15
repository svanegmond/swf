import type { ComponentType } from "react";
import { AGENT_SURFACE_VIEW_ID } from "../../../shared/protocol.ts";

export type ViewId = string;

export type ViewDefinition<Id extends string = string> = {
  readonly id: Id;
  readonly title: string;
  readonly Component: ComponentType;
};

export function defineView<const Id extends string>(definition: ViewDefinition<Id>): ViewDefinition<Id> {
  return definition;
}

/** One document the Detail can show: a workspace file (page, saved surface), a diff, or a view such as the Agent surface. */
export type ViewerDoc =
  | { readonly kind: "file"; readonly path: string }
  | { readonly kind: "diff"; readonly path: string }
  | { readonly kind: "view"; readonly id: ViewId }
  /** An agent's collection: with an `item`, that item's detail; without, only the collection. */
  | { readonly kind: "collection"; readonly id: string; readonly item?: string };

/** The document shown, or none. */
export type ViewerSelection = { readonly kind: "none" } | ViewerDoc;

export const NO_SELECTION: ViewerSelection = { kind: "none" };

export function selectionKey(selection: ViewerSelection): string {
  switch (selection.kind) {
    case "none":
      return "none";
    case "file":
    case "diff":
      return `${selection.kind}:${selection.path}`;
    case "view":
      return `view:${selection.id}`;
    case "collection":
      return `collection:${selection.id}${selection.item === undefined ? "" : `/${selection.item}`}`;
  }
}

export function isSelectedFile(selection: ViewerSelection, path: string): boolean {
  return selection.kind === "file" && selection.path === path;
}

export function isSelectedCollection(selection: ViewerSelection, id: string, item: string): boolean {
  return selection.kind === "collection" && selection.id === id && selection.item === item;
}

export function isSelectedDiff(selection: ViewerSelection, path: string): boolean {
  return selection.kind === "diff" && selection.path === path;
}

/** File body refresh key. Selection identity is not a version. */
export function focusedEntryMtime(selection: ViewerSelection, fileMtimes: Record<string, number>): number | undefined {
  if (selection.kind !== "file") return undefined;
  return fileMtimes[selection.path];
}

/** What the breadcrumb says: the file's path, the diff's path, or the view's title. */
export function selectionCrumb(selection: ViewerSelection, viewTitle: (id: ViewId) => string | undefined, collectionCrumb: (id: string, item: string | undefined) => string = (id) => id): string {
  if (selection.kind === "none") return "";
  if (selection.kind === "view") return viewTitle(selection.id) ?? selection.id;
  if (selection.kind === "collection") return collectionCrumb(selection.id, selection.item);
  return selection.kind === "diff" ? `± ${selection.path}` : selection.path;
}

/** When the shown document last changed: a page's mtime, the Agent surface's last push, or a collection item's `updatedAt`. A diff says nothing. */
export function selectionChangedAt(app: { fileMtimes: Record<string, number>; surfaceAt: number | undefined }, selection: ViewerSelection, collectionAt: (id: string, item: string) => number | undefined = () => undefined): number | undefined {
  if (selection.kind === "collection") return selection.item === undefined ? undefined : collectionAt(selection.id, selection.item);
  if (selection.kind === "view") return selection.id === AGENT_SURFACE_VIEW_ID ? app.surfaceAt : undefined;
  if (selection.kind !== "file") return undefined;
  return app.fileMtimes[selection.path];
}

/** The document changed after it was opened here (its time moved past the one seen when it was opened). */
export function changedWhileOpen(openedAt: number | undefined, changedAt: number | undefined): boolean {
  return openedAt !== undefined && changedAt !== undefined && changedAt > openedAt;
}

/** The server relays a failed read as its message; Node's missing-file message names ENOENT (test/pins it against a real read). */
export const isNotFoundError = (message: string): boolean => /ENOENT|no such file/i.test(message);

const HASH_KEY = "open";

/** `#open=pages/x.md`, `#open=diff:pages/x.md`, `#open=view:agent-surface`, `#open=collection:<id>/<item>`; nothing open is no hash. */
export function selectionHash(selection: ViewerSelection): string {
  if (selection.kind === "none") return "";
  const escape = (value: string) => encodeURIComponent(value).replace(/%2F/g, "/");
  const value =
    selection.kind === "file"
      ? escape(selection.path)
      : selection.kind === "diff"
        ? `diff:${escape(selection.path)}`
        : selection.kind === "collection"
          ? `collection:${selection.id}${selection.item === undefined ? "" : `/${escape(selection.item)}`}`
          : `view:${escape(selection.id)}`;
  return `#${HASH_KEY}=${value}`;
}

/** The inverse of `selectionHash`; anything else is nothing open. */
export function parseSelectionHash(hash: string): ViewerSelection {
  const match = new RegExp(`^#${HASH_KEY}=(.+)$`).exec(hash);
  if (!match) return NO_SELECTION;
  const raw = match[1]!;
  const decode = (value: string): string | undefined => {
    try {
      return decodeURIComponent(value);
    } catch {
      return undefined;
    }
  };
  const doc = (): ViewerDoc | undefined => {
    if (raw.startsWith("diff:")) {
      const path = decode(raw.slice(5));
      return path ? { kind: "diff", path } : undefined;
    }
    if (raw.startsWith("collection:")) {
      // the id ends at the first "/"; the item after it may contain "/" itself
      const [id = "", ...rest] = raw.slice(11).split("/");
      if (id === "") return undefined;
      const item = rest.length === 0 ? undefined : decode(rest.join("/"));
      return item === undefined || item === "" ? { kind: "collection", id } : { kind: "collection", id, item };
    }
    if (raw.startsWith("view:")) {
      const id = decode(raw.slice(5));
      return id ? { kind: "view", id } : undefined;
    }
    const path = decode(raw);
    return path ? { kind: "file", path } : undefined;
  };
  return doc() ?? NO_SELECTION;
}
