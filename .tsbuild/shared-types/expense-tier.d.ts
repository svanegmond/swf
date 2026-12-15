export declare const EXPENSE_TIERS: readonly ["free", "budget", "standard", "gold", "platinum"];
export type ExpenseTier = (typeof EXPENSE_TIERS)[number];
/** Blended $/M tokens, weighting prompt 3:1 over completion. Inputs are $ per token, as OpenRouter lists them. */
export declare function blendedPerMillion(promptPerToken: number, completionPerToken: number): number;
export declare function expenseTierFromPricing(promptPerToken: number, completionPerToken: number): ExpenseTier;
export declare function expenseTierLabel(tier: ExpenseTier): string;
