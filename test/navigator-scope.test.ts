import { describe, expect, it } from "vitest";
import type { WorkspaceEntry } from "../shared/protocol.ts";
import { entriesInScope } from "../client/src/navigator/scope.ts";
import { activeMode, enabledModes } from "../client/src/navigator/sidebar.ts";

const file = (path: string): WorkspaceEntry => ({ path, name: path.split("/").pop() ?? path, kind: "file", size: 3 });
const dir = (path: string): WorkspaceEntry => ({ path, name: path.split("/").pop() ?? path, kind: "dir" });

describe("navigator scope", () => {
  const entries = [dir("pages"), file("pages/roadmap.md"), file("server/app.ts"), file("pages-extra/nope.md")];

  it("lists the whole workspace or only pages/", () => {
    expect(entriesInScope(entries, "files")).toBe(entries);
    expect(entriesInScope(entries, "pages").map((entry) => entry.path)).toEqual(["pages", "pages/roadmap.md"]);
  });
});

describe("sidebar modes", () => {
  it("offers pages and files unless ui.json says otherwise, deduplicating modes", () => {
    expect(enabledModes(undefined)).toEqual(["pages", "files"]);
    expect(enabledModes({ modes: ["changed", "pages", "changed"] })).toEqual(["changed", "pages"]);
    expect(enabledModes({ modes: [] })).toEqual(["pages", "files"]);
  });

  it("keeps the user's pick while it is enabled, then the configured default, then the first mode", () => {
    expect(activeMode("files", undefined)).toBe("files");
    expect(activeMode("changed", undefined)).toBe("pages");
    expect(activeMode(undefined, { modes: ["files", "changed"], default: "changed" })).toBe("changed");
    expect(activeMode("pages", { modes: ["files", "changed"], default: "pages" })).toBe("files");
  });
});
