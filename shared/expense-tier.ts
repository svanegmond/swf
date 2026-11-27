export const EXPENSE_TIERS = ["free", "budget", "standard", "gold", "platinum"] as const;
export type ExpenseTier = (typeof EXPENSE_TIERS)[number];

/** Blended $/M tokens, weighting prompt 3:1 over completion. Inputs are $ per token, as OpenRouter lists them. */
export function blendedPerMillion(promptPerToken: number, completionPerToken: number): number {
  return ((3 * promptPerToken + completionPerToken) / 4) * 1_000_000;
}

export function expenseTierFromPricing(promptPerToken: number, completionPerToken: number): ExpenseTier {
  if (promptPerToken === 0 && completionPerToken === 0) return "free";
  const blended = blendedPerMillion(promptPerToken, completionPerToken);
  if (blended < 0.5) return "budget";
  if (blended <= 4) return "standard";
  if (blended <= 15) return "gold";
  return "platinum";
}

export function expenseTierLabel(tier: ExpenseTier): string {
  return tier.charAt(0).toUpperCase() + tier.slice(1);
}
