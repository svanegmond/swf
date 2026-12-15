/** Built-in UI themes. Selected by name in `.swf/ui.json`. */
export declare const THEME_IDS: readonly ["default", "ember", "paper", "tide", "moss", "ink", "day", "plum", "dune"];
export type ThemeId = (typeof THEME_IDS)[number];
type Theme = {
    description: string;
    vars: Record<string, string>;
};
export declare const THEMES: Record<ThemeId, Theme>;
export {};
