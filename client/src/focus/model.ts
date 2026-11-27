import type { ComponentType } from "react";

export type ViewId = string;

export type ViewDefinition<Id extends string = string> = {
  readonly id: Id;
  readonly castLabel: string;
  readonly title: string;
  readonly Component: ComponentType;
};

export function defineView<const Id extends string>(definition: ViewDefinition<Id>): ViewDefinition<Id> {
  return definition;
}

export type FocusSelection =
  | { readonly kind: "none" }
  | { readonly kind: "file"; readonly path: string }
  | { readonly kind: "diff"; readonly path: string }
  | { readonly kind: "view"; readonly id: ViewId };

export type FocusState = {
  readonly selection: FocusSelection;
};

export function defaultFocus(): FocusState {
  return { selection: { kind: "none" } };
}

export function selectFocus(state: FocusState, selection: FocusSelection): FocusState {
  return { ...state, selection };
}

export function isSelectedFile(selection: FocusSelection, path: string): boolean {
  return selection.kind === "file" && selection.path === path;
}

export function isSelectedDiff(selection: FocusSelection, path: string): boolean {
  return selection.kind === "diff" && selection.path === path;
}

export function isSelectedView(selection: FocusSelection, id: ViewId): boolean {
  return selection.kind === "view" && selection.id === id;
}

/** File body refresh key. Selection identity is not a version. */
export function focusedEntryMtime(selection: FocusSelection, fileMtimes: Record<string, number>): number | undefined {
  if (selection.kind !== "file") return undefined;
  return fileMtimes[selection.path];
}
