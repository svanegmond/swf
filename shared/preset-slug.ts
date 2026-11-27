export const PRESET_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Best-effort kebab-case from free text; may return "" when nothing usable remains. */
export function toPresetSlug(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Error text for an invalid or taken slug, or null when it may be used. `allow` is the slug being renamed. */
export function presetSlugError(slug: string, existing: readonly string[], allow?: string): string | null {
  if (!slug) return "Enter a name";
  if (!PRESET_SLUG_PATTERN.test(slug)) return "Use lowercase letters, digits, and single dashes";
  if (slug !== allow && existing.includes(slug)) return "A preset with this name exists";
  return null;
}

/** First free `base`, `base-2`, `base-3`… not in `existing`. */
export function freePresetSlug(base: string, existing: readonly string[]): string {
  const root = toPresetSlug(base) || "preset";
  if (!existing.includes(root)) return root;
  for (let n = 2; ; n++) if (!existing.includes(`${root}-${n}`)) return `${root}-${n}`;
}
