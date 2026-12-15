/**
 * Reasoning effort as stored on a model config: an effort slug the model's provider lists (OpenRouter's
 * `reasoning.supported_efforts`), or `none`. Known slugs sort in this order; others follow in the order the wire gave.
 */
export declare const KNOWN_EFFORTS: readonly ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
export type ReasoningEffort = string;
/** The pinned pi-durable `configure()` takes this vocabulary (ModelThinkingLevel). */
declare const THINKING_LEVELS: readonly ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
export type ThinkingLevel = (typeof THINKING_LEVELS)[number];
/** Maps a known ReasoningEffort 1:1 to ThinkingLevel ("none" -> "off"); throws on unknown effort slugs. */
export declare function effortToThinking(effort: ReasoningEffort): ThinkingLevel;
/** Known efforts in canonical order, then the rest in the order given. Duplicates and non-slugs are dropped. */
export declare function sortEfforts(efforts: readonly string[]): ReasoningEffort[];
export {};
