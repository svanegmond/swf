export const TOGGLEABLE_EXTENSIONS = ["coding-tools", "pages", "cron", "subagent"] as const;
export type ToggleableExtension = (typeof TOGGLEABLE_EXTENSIONS)[number];

export const TOOL_PRESETS = ["chat", "pages", "full"] as const;
export type ToolPreset = (typeof TOOL_PRESETS)[number];

type ToggleFlags = Record<ToggleableExtension, boolean>;

const CHAT_FLAGS: ToggleFlags = {
  "coding-tools": false,
  pages: false,
  cron: false,
  subagent: false,
};

const PRESET_EXTENSIONS: Record<ToolPreset, ToggleFlags> = {
  chat: CHAT_FLAGS,
  pages: { ...CHAT_FLAGS, pages: true },
  full: {
    "coding-tools": true,
    pages: true,
    cron: true,
    subagent: true,
  },
};

export function presetToExtensions(preset: ToolPreset): ToggleFlags {
  return { ...PRESET_EXTENSIONS[preset] };
}

export function applyPreset(
  extensions: Readonly<Record<string, boolean | undefined>>,
  preset: ToolPreset,
): Record<string, boolean> {
  const next: Record<string, boolean> = {};
  for (const [key, value] of Object.entries(extensions)) {
    if (typeof value === "boolean") next[key] = value;
  }
  return { ...next, ...presetToExtensions(preset) };
}

export function matchToolPreset(extensions: Readonly<Record<string, boolean | undefined>>): ToolPreset | undefined {
  const on = (name: ToggleableExtension) => extensions[name] !== false;
  for (const preset of TOOL_PRESETS) {
    const row = PRESET_EXTENSIONS[preset];
    if (TOGGLEABLE_EXTENSIONS.every((name) => on(name) === row[name])) return preset;
  }
  return undefined;
}
