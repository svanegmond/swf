import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Bar } from "../bars.tsx";
import { store } from "../store.ts";
import { uiState } from "../uistate.ts";
import { createPage } from "./ListsPanel.tsx";

const centerBar = () => renderToStaticMarkup(createElement(Bar, { name: "center" }));

function serve() {
  return vi.spyOn(store, "rpc").mockImplementation(async (method) => {
    if (method === "pages_create") return { path: "notes.md", mtimeMs: 1 };
    if (method === "workspace_list") return { entries: [] };
    throw new Error(`unexpected rpc ${method}`);
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  uiState.set({ editingPath: undefined, newPageOpen: false });
  store.drop();
});

describe("new page", () => {
  it("opens the created page in the editor", async () => {
    serve();
    store.state = { ...store.state, connected: true };
    store.select({ kind: "none" });
    uiState.set({ newPageOpen: true });

    await createPage("notes");

    expect(store.state.selection).toEqual({ kind: "file", path: "pages/notes.md" });
    expect(uiState.get().editingPath).toBe("pages/notes.md");
    expect(uiState.get().newPageOpen).toBe(false);
    expect(centerBar()).not.toContain('data-action="edit-page"');
  });

  it("stays in the editor when the previously open page leaves Focus", async () => {
    serve();
    store.state = { ...store.state, connected: true };
    store.select({ kind: "file", path: "pages/old.md" });
    expect(centerBar()).toContain('data-action="edit-page"');

    await createPage("notes");
    // The old page's Focus unmounts after the new selection commits.
    uiState.stopEditing("pages/old.md");

    expect(uiState.get().editingPath).toBe("pages/notes.md");
    expect(centerBar()).not.toContain('data-action="edit-page"');
  });
});
