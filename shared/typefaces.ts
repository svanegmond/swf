/**
 * Built-in typefaces, selected by name in `.swf/ui.json`. A typeface fills four roles; each omitted role keeps the system value,
 * which the stylesheet also states in `:root` so the app is typed before config loads (typefaces.test.ts keeps the two equal).
 * Stacks lead with fonts Apple platforms ship, then name the nearest equivalent elsewhere, and end in a generic family.
 *
 * Three serifs, one per class, so the choice is a real one: editorial is New York (modern), literary is Iowan Old Style
 * (old-style, calligraphic), newsprint is Charter (transitional, sturdy). High-contrast faces (Didot, Bodoni, Baskerville)
 * are left out: their hairlines break up at reading size on the dark themes.
 *
 *   --font-ui      controls, tables, page chrome
 *   --font-prose   what people read: messages, pages, summaries
 *   --font-chrome  small furniture inside a transcript: who lines, markers, disclosure heads
 *   --font-code    code, commands, paths, numbers that must align
 */
export const TYPEFACE_IDS = ["system", "humanist", "editorial", "literary", "newsprint"] as const;
export type TypefaceId = (typeof TYPEFACE_IDS)[number];

type Typeface = {
  description: string;
  vars: Record<string, string>;
};

const SANS = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const CODE = 'ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace';
const HUMANIST = '"Avenir Next", Seravek, "Gill Sans", "Segoe UI", system-ui, sans-serif';

export const TYPEFACES: Record<TypefaceId, Typeface> = {
  system: { description: "The system sans, a monospace for code", vars: { "--font-ui": SANS, "--font-prose": "var(--font-ui)", "--font-chrome": "var(--font-ui)", "--font-code": CODE } },
  humanist: {
    description: "Avenir Next: open, warm sans throughout",
    vars: { "--font-ui": HUMANIST, "--font-prose": HUMANIST, "--font-chrome": HUMANIST },
  },
  editorial: {
    description: "New York: a modern, crisp serif for reading; the system sans for controls",
    vars: { "--font-prose": 'ui-serif, "New York", "Iowan Old Style", Charter, Georgia, serif' },
  },
  literary: {
    description: "Iowan Old Style: a warm, bookish old-style serif for reading; the system sans for controls",
    vars: { "--font-prose": '"Iowan Old Style", Palatino, "Palatino Linotype", "URW Palladio L", P052, serif' },
  },
  newsprint: {
    description: "Charter: a sturdy, large-eyed serif made for rough screens; the system sans for controls",
    vars: { "--font-prose": 'Charter, "Bitstream Charter", "Sitka Text", Cambria, serif' },
  },
};
