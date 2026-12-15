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
export declare const TYPEFACE_IDS: readonly ["system", "humanist", "editorial", "literary", "newsprint"];
export type TypefaceId = (typeof TYPEFACE_IDS)[number];
type Typeface = {
    description: string;
    vars: Record<string, string>;
};
export declare const TYPEFACES: Record<TypefaceId, Typeface>;
export {};
