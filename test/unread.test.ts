import { describe, expect, it } from "vitest";
import type { FocusSelection } from "../client/src/focus/model.ts";
import { baselineSeen, hasUnreadInScope, isUnread, markSeenInScope, pageIndexFromRows } from "../client/src/navigator/unread.ts";
import type { WorkspaceEntry } from "../shared/protocol.ts";

const mtimes = { "pages/a.md": 10, "src/b.ts": 20 };

const entries: WorkspaceEntry[] = [
  { kind: "file", path: "pages/a.md", name: "a.md", size: 1 },
  { kind: "file", path: "src/b.ts", name: "b.ts", size: 1 },
];

describe("markSeenInScope", () => {
  it("clears unread only inside the pages scope", () => {
    expect(markSeenInScope({}, mtimes, entries, "pages")).toEqual({ "pages/a.md": 10 });
  });

  it("marks every file when the scope is files", () => {
    expect(markSeenInScope({ "pages/a.md": 1 }, mtimes, entries, "files")).toEqual({
      "pages/a.md": 10,
      "src/b.ts": 20,
    });
  });
});

const file = (path: string): WorkspaceEntry => ({ kind: "file", path, name: path.split("/").pop()!, size: 1 });
const dir = (path: string): WorkspaceEntry => ({ kind: "dir", path, name: path.split("/").pop()! });
const none: FocusSelection = { kind: "none" };

describe("isUnread", () => {
  it("is true for a file changed after the version last viewed, and for one never viewed", () => {
    expect(isUnread({ "a.md": 5 }, { "a.md": 6 }, file("a.md"), none)).toBe(true);
    expect(isUnread({}, { "a.md": 1 }, file("a.md"), none)).toBe(true);
  });

  it("is false for an unchanged file, a folder, unknown mtime, and the file that is open", () => {
    expect(isUnread({ "a.md": 6 }, { "a.md": 6 }, file("a.md"), none)).toBe(false);
    expect(isUnread({}, {}, dir("notes"), none)).toBe(false);
    expect(isUnread({}, { "a.md": 6 }, file("a.md"), { kind: "file", path: "a.md" })).toBe(false);
    expect(isUnread({}, {}, file("a.md"), none)).toBe(false);
  });
});

describe("hasUnreadInScope", () => {
  it("looks only at the scope, and ignores the open file like the file dot does", () => {
    expect(hasUnreadInScope({}, mtimes, entries, "pages", none)).toBe(true);
    expect(hasUnreadInScope({ "pages/a.md": 10 }, mtimes, entries, "pages", none)).toBe(false);
    expect(hasUnreadInScope({ "pages/a.md": 10 }, mtimes, entries, "files", none)).toBe(true);
    expect(hasUnreadInScope({}, mtimes, entries, "pages", { kind: "file", path: "pages/a.md" })).toBe(false);
  });
});

describe("baselineSeen", () => {
  const paths = ["a.md", "b.md"];
  const fileMtimes = { "a.md": 10, "b.md": 20 };

  it("counts every listed file as seen on the first ever visit, so only later changes show a dot", () => {
    expect(baselineSeen({}, paths, fileMtimes, { firstVisit: true, baselined: false })).toEqual({ lastSeen: { "a.md": 10, "b.md": 20 }, changed: true });
  });

  it("on a later visit counts files never recorded as seen at first sight, and keeps what was recorded", () => {
    const result = baselineSeen({ "a.md": 3 }, paths, fileMtimes, { firstVisit: false, baselined: false });
    expect(result).toEqual({ lastSeen: { "a.md": 3, "b.md": 20 }, changed: true });
    expect(isUnread(result.lastSeen, fileMtimes, file("a.md"), none)).toBe(true);
  });

  it("reports no change when a later visit has nothing new, and never alters the input", () => {
    const recorded = { "a.md": 10, "b.md": 20 };
    const result = baselineSeen(recorded, paths, fileMtimes, { firstVisit: false, baselined: false });
    expect(result).toEqual({ lastSeen: recorded, changed: false });
    expect(result.lastSeen).toBe(recorded);
  });

  it("after the first listing of the session, a file that appears stays unread", () => {
    const result = baselineSeen({ "a.md": 10 }, paths, fileMtimes, { firstVisit: false, baselined: true });
    expect(result.changed).toBe(false);
    expect(isUnread(result.lastSeen, fileMtimes, file("b.md"), none)).toBe(true);
  });
});

describe("pageIndexFromRows", () => {
  it("updates mtimes from a truncated index and leaves the seen baseline", () => {
    const result = pageIndexFromRows({}, { "pages/old.md": 1 }, [{ path: "new.md", mtimeMs: 5 }], true, { firstVisit: true, baselined: false });
    expect(result).toMatchObject({ seenBaseline: false, changed: false, lastSeen: {}, fileMtimes: { "pages/old.md": 1, "pages/new.md": 5 } });
  });

  it("baselines a first visit from a complete index", () => {
    const result = pageIndexFromRows({}, {}, [{ path: "a.md", mtimeMs: 5 }], false, { firstVisit: true, baselined: false });
    expect(result.seenBaseline).toBe(true);
    expect(result.lastSeen).toEqual({ "pages/a.md": 5 });
  });
});