import { describe, expect, it } from "vitest";
import { blendedPerMillion, expenseTierFromPricing } from "../shared/expense-tier.ts";

describe("expense tier", () => {
  it("marks zero pricing as free", () => {
    expect(expenseTierFromPricing(0, 0)).toBe("free");
  });

  it("buckets blended $/M per plan rules", () => {
    const prompt = 0.2 / 1_000_000;
    const completion = 0.6 / 1_000_000;
    expect(blendedPerMillion(prompt, completion)).toBeCloseTo(0.3, 5);
    expect(expenseTierFromPricing(prompt, completion)).toBe("budget");
    const goldPrompt = 8 / 1_000_000;
    const goldCompletion = 24 / 1_000_000;
    expect(expenseTierFromPricing(goldPrompt, goldCompletion)).toBe("gold");
    const platPrompt = 30 / 1_000_000;
    const platCompletion = 80 / 1_000_000;
    expect(expenseTierFromPricing(platPrompt, platCompletion)).toBe("platinum");
  });
});
