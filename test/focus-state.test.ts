import { describe, expect, it } from "vitest";
import { browserFocusPersistence, FOCUS_KEY } from "../client/src/focus/persistence.ts";
import {
  defaultFocus,
  focusedEntryMtime,
  selectFocus,
  type FocusState,
} from "../client/src/focus/model.ts";

const defaults = (): FocusState => defaultFocus();

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

describe("focus transitions", () => {
  it("starts on nothing, then updates selection without mutating anything else when focus moves", () => {
    const base = defaults();
    expect(base).toEqual({ selection: { kind: "none" } });
    const opened = selectFocus(base, { kind: "view", id: "pulse" });
    expect(opened).toEqual({ selection: { kind: "view", id: "pulse" } });

    const again = selectFocus(opened, { kind: "view", id: "pulse" });
    expect(again).toEqual(opened);

    const extra = selectFocus(opened, { kind: "view", id: "later" });
    expect(extra).toEqual({ selection: { kind: "view", id: "later" } });

    const file = selectFocus(extra, { kind: "file", path: "pages/roadmap.md" });
    expect(file.selection).toEqual({ kind: "file", path: "pages/roadmap.md" });

    const closed = selectFocus(file, { kind: "none" });
    expect(closed.selection).toEqual({ kind: "none" });

    const diff = selectFocus(closed, { kind: "diff", path: "notes.txt" });
    expect(diff.selection).toEqual({ kind: "diff", path: "notes.txt" });
  });

  it("treats file mtime as the re-read key and ignores a repeated selection", () => {
    const selection = { kind: "file" as const, path: "pages/a.md" };
    const fileMtimes = { "pages/a.md": 10 };
    expect(focusedEntryMtime(selection, fileMtimes)).toBe(10);
    expect(focusedEntryMtime(selectFocus({ selection }, selection).selection, fileMtimes)).toBe(10);
    expect(focusedEntryMtime(selection, { "pages/a.md": 11 })).toBe(11);
    expect(focusedEntryMtime({ kind: "view", id: "pulse" }, fileMtimes)).toBeUndefined();
    expect(focusedEntryMtime({ kind: "none" }, fileMtimes)).toBeUndefined();
  });
});

describe("focus persistence", () => {
  it("round-trips selection only", () => {
    const storage = memoryStorage();
    const persistence = browserFocusPersistence(storage);
    const view = selectFocus(defaults(), { kind: "view", id: "pulse" });
    persistence.save(view);
    expect(persistence.load(defaultFocus())).toEqual(view);

    const diff = selectFocus(defaults(), { kind: "diff", path: "notes.txt" });
    persistence.save(diff);
    expect(persistence.load(defaultFocus())).toEqual(diff);
  });

  it("resets to defaults on extra keys, bad selections, corrupt JSON, or wrong version", () => {
    const storage = memoryStorage();
    const persistence = browserFocusPersistence(storage);
    const customDefaults = selectFocus(defaults(), { kind: "view", id: "pulse" });

    storage.setItem(FOCUS_KEY, JSON.stringify({
      version: 1,
      selection: { kind: "view", id: "plugin-later" },
      extra: true,
    }));
    expect(persistence.load(customDefaults)).toEqual(customDefaults);

    storage.setItem(FOCUS_KEY, JSON.stringify({
      version: 1,
      selection: { kind: "file", path: "" },
    }));
    expect(persistence.load(customDefaults)).toEqual(customDefaults);

    storage.setItem(FOCUS_KEY, JSON.stringify({
      version: 1,
      selection: { kind: "none", extra: true },
    }));
    expect(persistence.load(customDefaults)).toEqual(customDefaults);

    storage.setItem(FOCUS_KEY, JSON.stringify({ version: 1 }));
    expect(persistence.load(customDefaults)).toEqual(customDefaults);

    storage.setItem(FOCUS_KEY, "{");
    expect(persistence.load(customDefaults)).toEqual(customDefaults);

    storage.setItem(FOCUS_KEY, JSON.stringify({ version: 2, selection: { kind: "none" } }));
    expect(persistence.load(customDefaults)).toEqual(customDefaults);
  });
});
