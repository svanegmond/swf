import { useTeamState } from "../rooms.ts";
import { useConfig } from "../store.ts";
import { useUi } from "../uistate.ts";
import type { TreeScope } from "./scope.ts";
import { activeMode, enabledModes, SIDEBAR_MODES, type SidebarConfig } from "./sidebar.ts";

/** One body the sidebar can show; `rooms` is offered once a room exists. */
export type SidebarView = { id: string; label: string; scope: TreeScope | undefined };

export function useSidebar(): { views: readonly SidebarView[]; view: SidebarView } {
  const config = useConfig<{ sidebar?: SidebarConfig }>("ui")?.sidebar;
  const ui = useUi();
  const hasRooms = Object.keys(useTeamState().rooms).length > 0;
  const views: SidebarView[] = enabledModes(config).map((id) => ({ id, ...SIDEBAR_MODES[id] }));
  const rooms: SidebarView = { id: "rooms", label: "Rooms", scope: undefined };
  if (hasRooms) {
    views.unshift(rooms);
    if (ui.sidebarMode === "rooms" || ui.sidebarMode === undefined) return { views, view: rooms };
  }
  const mode = activeMode(ui.sidebarMode, config);
  return { views, view: views.find((view) => view.id === mode)! };
}
