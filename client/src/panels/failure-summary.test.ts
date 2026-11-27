import { describe, expect, it } from "vitest";
import { failureSummary } from "./failure-summary.ts";

describe("stopped-run failure summary", () => {
  it("keeps a structured payment-required response compact and actionable", () => {
    const detail = JSON.stringify({
      error: { message: "Synthetic provider response", metadata: { previous_errors: ["repeated diagnostic payload"] } },
      status: 402,
    });

    expect(failureSummary(detail)).toBe("error: 402: Synthetic provider response");
    expect(failureSummary(detail)).not.toContain("repeated diagnostic payload");
  });

  it("puts an OpenRouter billing error on one line with its status and type", () => {
    const body = JSON.stringify({
      type: "error",
      error: {
        type: "billing_error",
        message: "This request requires more credits, or fewer max_tokens.",
        error_type: "payment_required",
      },
      request_id: "gen-1",
      metadata: { remedy_hint: "Add credits", previous_errors: [{ code: 402 }] },
    });

    expect(failureSummary(`error: 402 ${body}`)).toBe(
      "error: 402 payment_required: This request requires more credits, or fewer max_tokens.",
    );
    expect(failureSummary(body)).toBe("error: payment_required: This request requires more credits, or fewer max_tokens.");
  });

  it("uses a structured error message instead of showing the JSON envelope", () => {
    expect(failureSummary(JSON.stringify({ error: { message: "Synthetic rejection" }, metadata: { attempts: [1, 2] } }))).toBe(
      "Synthetic rejection",
    );
  });

  it("reads a status-prefixed body whose message is at the top level", () => {
    const body = JSON.stringify({
      message: "This request requires more credits, or fewer max_tokens.",
      error_type: "payment_required",
    });

    expect(failureSummary(`402: ${body}`)).toBe(
      "error: 402 payment_required: This request requires more credits, or fewer max_tokens.",
    );
  });

  it("keeps the first three lines of an ordinary failure", () => {
    expect(failureSummary("Synthetic failure\nsecond line\nthird line\nfourth line")).toBe("Synthetic failure\nsecond line\nthird line");
  });

  it("omits a URL that crosses the truncation boundary instead of linking to a partial address", () => {
    const prefix = "Failure: " + "x".repeat(360) + " ";
    const url = "https://example.com/" + "a".repeat(80);
    expect(failureSummary(prefix + url)).toBe(prefix + "…");
    expect(failureSummary("See https://example.com/help " + "x".repeat(500))).toContain("https://example.com/help");
  });

  it("bounds an unusually long one-line failure", () => {
    expect(failureSummary("x".repeat(500))).toHaveLength(398);
  });
});
