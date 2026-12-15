export declare const PRESET_SLUG_PATTERN: RegExp;
/** Best-effort kebab-case from free text; may return "" when nothing usable remains. */
export declare function toPresetSlug(raw: string): string;
/** Error text for an invalid or taken slug, or null when it may be used. `allow` is the slug being renamed. */
export declare function presetSlugError(slug: string, existing: readonly string[], allow?: string): string | null;
/** First free `base`, `base-2`, `base-3`… not in `existing`. */
export declare function freePresetSlug(base: string, existing: readonly string[]): string;
