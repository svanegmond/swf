import type { SidebarModeId } from "../../../shared/ui-ids.ts";
import type { TreeScope } from "./scope.ts";

export const SIDEBAR_MODES = {
  pages: { label: "Pages", scope: "pages" },
  files: { label: "Files", scope: "files" },
  changed: { label: "Changed", scope: undefined },
} as const satisfies Record<SidebarModeId, { label: string; scope: TreeScope | undefined }>;

export type SidebarMode = SidebarModeId;

export type SidebarConfig = { modes?: readonly SidebarMode[]; default?: string };

const DEFAULT_MODES: readonly SidebarMode[] = ["pages", "files"];

function isMode(value: unknown): value is SidebarMode {
  return typeof value === "string" && Object.hasOwn(SIDEBAR_MODES, value);
}

export function enabledModes(config: SidebarConfig | undefined): readonly SidebarMode[] {
  const modes = config?.modes;
  return modes && modes.length > 0 ? [...new Set(modes)] : DEFAULT_MODES;
}

/** The user's last pick wins while it is still enabled; then ui.json `default`; then the first enabled mode. */
export function activeMode(picked: unknown, config: SidebarConfig | undefined): SidebarMode {
  const modes = enabledModes(config);
  if (isMode(picked) && modes.includes(picked)) return picked;
  if (isMode(config?.default) && modes.includes(config.default)) return config.default;
  return modes[0]!;
}
