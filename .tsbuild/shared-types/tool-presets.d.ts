export declare const TOGGLEABLE_EXTENSIONS: readonly ["coding-tools", "pages", "cron", "subagent"];
export declare const TOOL_PRESETS: readonly ["chat", "pages", "full"];
export type ToolPreset = (typeof TOOL_PRESETS)[number];
export declare function applyPreset(extensions: Readonly<Record<string, boolean | undefined>>, preset: ToolPreset): Record<string, boolean>;
export declare function matchToolPreset(extensions: Readonly<Record<string, boolean | undefined>>): ToolPreset | undefined;
