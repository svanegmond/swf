/**
 * Reasoning effort as stored on a model config: an effort slug the model's provider lists (OpenRouter's
 * `reasoning.supported_efforts`), or `none`. Known slugs sort in this order; others follow in the order the wire gave.
 */
export const KNOWN_EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ReasoningEffort = string;

export const EFFORT_SLUG_PATTERN = /^[a-z][a-z0-9_-]*$/;

/** The pinned pi-durable `configure()` takes this vocabulary (ModelThinkingLevel). */
export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];

const TO_THINKING: Record<(typeof KNOWN_EFFORTS)[number], ThinkingLevel> = {
  none: "off",
  minimal: "minimal",
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "xhigh",
  max: "max",
};

/** Maps a known ReasoningEffort 1:1 to ThinkingLevel ("none" -> "off"); throws on unknown effort slugs. */
export function effortToThinking(effort: ReasoningEffort): ThinkingLevel {
  if (!Object.hasOwn(TO_THINKING, effort)) {
    throw new Error(`Unknown reasoning effort "${effort}"; expected one of: ${KNOWN_EFFORTS.join(", ")}`);
  }
  return TO_THINKING[effort as keyof typeof TO_THINKING];
}

/** Known efforts in canonical order, then the rest in the order given. Duplicates and non-slugs are dropped. */
export function sortEfforts(efforts: readonly string[]): ReasoningEffort[] {
  const listed = [...new Set(efforts.filter((effort) => EFFORT_SLUG_PATTERN.test(effort)))];
  const known = KNOWN_EFFORTS.filter((effort) => listed.includes(effort));
  return [...known, ...listed.filter((effort) => !(KNOWN_EFFORTS as readonly string[]).includes(effort))];
}
