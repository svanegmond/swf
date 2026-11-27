import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SurfaceDocument } from "./SurfaceDocument.tsx";

describe("SurfaceDocument", () => {
  it("renders surface blocks from a validated document", () => {
    const html = renderToStaticMarkup(createElement(SurfaceDocument, {
      document: {
        blocks: [
          { kind: "heading", text: "Today" },
          { kind: "text", text: "All clear." },
          { kind: "fields", rows: [{ label: "Spend", value: "$1.20" }] },
        ],
      },
    }));
    expect(html).toContain('data-surface="document"');
    expect(html).toContain('data-surface-heading');
    expect(html).toContain("Today");
    expect(html).toContain('data-surface-fields');
    expect(html).toContain("$1.20");
  });
});
