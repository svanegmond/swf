import { hasOnly } from "../../../shared/protocol.ts";
import { type FocusSelection, type FocusState } from "./model.ts";

export const FOCUS_KEY = "swf.focus.v1";

export type PersistedFocusV1 = {
  readonly version: 1;
  readonly selection: FocusSelection;
};

export interface FocusPersistence {
  load(defaults: FocusState): FocusState;
  save(state: FocusState): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseSelection(value: unknown): FocusSelection | undefined {
  if (!isRecord(value)) return undefined;
  if (value.kind === "none" && hasOnly(value, ["kind"])) return { kind: "none" };
  if (value.kind === "file" && hasOnly(value, ["kind", "path"]) && typeof value.path === "string" && value.path !== "") return { kind: "file", path: value.path };
  if (value.kind === "diff" && hasOnly(value, ["kind", "path"]) && typeof value.path === "string" && value.path !== "") return { kind: "diff", path: value.path };
  if (value.kind === "view" && hasOnly(value, ["kind", "id"]) && typeof value.id === "string" && value.id !== "") return { kind: "view", id: value.id };
  return undefined;
}

function parsePersistedFocus(value: unknown, defaults: FocusState): FocusState {
  if (!isRecord(value) || !hasOnly(value, ["version", "selection"]) || value.version !== 1) return defaults;
  const selection = parseSelection(value.selection);
  if (!selection) return defaults;
  return { selection };
}

function envelope(state: FocusState): PersistedFocusV1 {
  return { version: 1, selection: state.selection };
}

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key) {
      map.delete(key);
    },
    setItem(key, value) {
      map.set(key, value);
    },
  };
}

/** localStorage when the page has it. A memory stand-in elsewhere, so importing the store does not throw. */
export function browserStorage(): Storage {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.getItem(FOCUS_KEY);
      return localStorage;
    }
  } catch {
    // Node tests and private mode have no localStorage.
  }
  return memoryStorage();
}

export function browserFocusPersistence(storage: Storage): FocusPersistence {
  return {
    load(defaults) {
      const raw = storage.getItem(FOCUS_KEY);
      if (raw !== null) {
        try {
          return parsePersistedFocus(JSON.parse(raw) as unknown, defaults);
        } catch {
          return defaults;
        }
      }
      return defaults;
    },
    save(state) {
      storage.setItem(FOCUS_KEY, JSON.stringify(envelope(state)));
    },
  };
}
