import { describe, expect, it } from "vitest";
import { store } from "../store.ts";
import { catalogSnapshot, loadCatalog } from "./catalog.ts";

describe("model catalog loading", () => {
  it("an RPC made before the socket opens fails at once instead of waiting forever", async () => {
    await expect(store.rpc("models_catalog")).rejects.toThrow(/not connected/);
  });

  it("a failed load leaves an error to show and does not block the next load", async () => {
    await loadCatalog();
    expect(catalogSnapshot()).toMatchObject({ rows: null, loading: false, error: expect.stringMatching(/not connected/) });
    const again = loadCatalog();
    expect(catalogSnapshot().loading).toBe(true);
    await again;
    expect(catalogSnapshot().loading).toBe(false);
  });
});
