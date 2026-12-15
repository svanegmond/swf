/** Every piece a bar can hold. client/src/bars.tsx must render each one (its table is typed by this list), and ui.bars accepts only these. */
export declare const BAR_PIECE_IDS: readonly ["title", "nav", "agent-pill", "state-pill", "spacer", "spend-today", "panels", "settings", "context", "crumb", "close", "changed", "edit", "delete", "agent-heading"];
export type BarPieceId = (typeof BAR_PIECE_IDS)[number];
/** Every rebindable hotkey action. client/src/hotkeys.ts binds each one, and ui.hotkeys accepts only these keys. */
export declare const HOTKEY_ACTION_IDS: readonly ["panel-list", "panel-page", "panel-agent", "panel-deck", "page-unfocus", "agent-message", "agent-next", "agent-prev", "agent-stop", "agent-compact", "room-team", "settings-open", "section-agent", "section-context", "section-model", "section-prompt", "section-cron", "section-harness", "section-team", "section-theme", "section-chrome", "section-keys"];
export type HotkeyActionId = (typeof HOTKEY_ACTION_IDS)[number];
/** The bars a layout has. ui.bars is keyed by these, and client/src/bars.tsx defaults each. */
export declare const BAR_LANES: readonly ["global", "center", "agent"];
export type BarLane = (typeof BAR_LANES)[number];
/** Left sidebar heading modes. client/src/navigator/sidebar.ts labels and scopes each one, and ui.sidebar accepts only these. */
export declare const SIDEBAR_MODE_IDS: readonly ["pages", "files", "changed"];
export type SidebarModeId = (typeof SIDEBAR_MODE_IDS)[number];
