/** Every piece a bar can hold. client/src/bars.tsx must render each one (its table is typed by this list), and ui.bars accepts only these. */
export const BAR_PIECE_IDS = [
  "team", "title", "nav", "agent-status", "cast", "spacer", "cost", "panels", "settings", "context", "pages-heading", "mark-read", "new-page",
  "new-folder", "upload", "unselect", "page-title", "edit", "delete", "agent-heading", "agent-roots-toggle", "new-session", "compact", "stop", "compact-or-stop",
] as const;
export type BarPieceId = (typeof BAR_PIECE_IDS)[number];

/** Every rebindable hotkey action. client/src/hotkeys.ts binds each one, and ui.hotkeys accepts only these keys. */
export const HOTKEY_ACTION_IDS = [
  "panel-list", "panel-page", "panel-agent", "page-unfocus", "agent-message", "agent-stop", "agent-queue", "agent-new", "agent-compact",
  "team-picker", "settings-open", "section-agent", "section-context", "section-model", "section-prompt", "section-cron", "section-harness",
  "section-team", "section-theme", "section-chrome",
] as const;
export type HotkeyActionId = (typeof HOTKEY_ACTION_IDS)[number];

/** The bars a layout has. ui.bars is keyed by these, and client/src/bars.tsx defaults each. */
export const BAR_LANES = ["global", "pages", "center", "agent"] as const;
export type BarLane = (typeof BAR_LANES)[number];

/** Left sidebar heading modes. client/src/navigator/sidebar.ts labels and scopes each one, and ui.sidebar accepts only these. */
export const SIDEBAR_MODE_IDS = ["pages", "files", "changed"] as const;
export type SidebarModeId = (typeof SIDEBAR_MODE_IDS)[number];

/** What a queued follow-up does after a failed run. settings.afterFailedRun accepts only these. */
export const AFTER_FAILED_RUN = ["keep", "continue", "withdraw"] as const;
export type AfterFailedRun = (typeof AFTER_FAILED_RUN)[number];
