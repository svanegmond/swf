import { useRef } from "react";
import { comboFor, showCombo } from "../hotkeys.ts";
import { useConfig } from "../store.ts";
import { useTeam } from "../team.ts";
import { Icon, Kbd } from "../ui.tsx";
import { type SectionId, uiState, useUi } from "../uistate.ts";
import { keepFocusInside, useRestoreFocus } from "./focus-trap.ts";
import { SkillsSection } from "./skills-section.tsx";
import { AgentSection, ChromeSection, ContextSection, CronSection, HarnessSection, ModelSection, PromptSection, TeamSection, ThemeSection } from "./sections.tsx";

/* eslint-disable @typescript-eslint/no-explicit-any */
export const SECTIONS: { group: string; items: { id: SectionId; label: string; icon: string; color: string }[] }[] = [
  {
    group: "Agent",
    items: [
      { id: "agent", label: "Agent", icon: "agent", color: "var(--accent)" },
      { id: "context", label: "Context", icon: "context", color: "var(--accent)" },
      { id: "model", label: "Model", icon: "model", color: "var(--accent)" },
      { id: "prompt", label: "Prompt", icon: "prompt", color: "var(--accent)" },
    ],
  },
  {
    group: "Team (shared)",
    items: [{ id: "team", label: "Members", icon: "agent", color: "var(--fg-dim)" }],
  },
  {
    group: "Factory",
    items: [
      { id: "harness", label: "Tools", icon: "harness", color: "var(--accent)" },
      { id: "skills", label: "Skills", icon: "prompt", color: "var(--fg-dim)" },
      { id: "cron", label: "Cron", icon: "cron", color: "var(--fg-dim)" },
      { id: "theme", label: "Theme", icon: "theme", color: "var(--fg-dim)" },
      { id: "chrome", label: "Interface", icon: "keys", color: "var(--fg-dim)" },
    ],
  },
];

const BODY: Record<SectionId, () => JSX.Element | null> = {
  agent: AgentSection,
  context: ContextSection,
  model: ModelSection,
  prompt: PromptSection,
  skills: SkillsSection,
  harness: HarnessSection,
  team: TeamSection,
  cron: CronSection,
  theme: ThemeSection,
  chrome: ChromeSection,
};

export function SettingsModal() {
  const ui = useUi();
  const config = useConfig<any>("ui");
  const { agents, selected } = useTeam();
  const Body = BODY[ui.section];
  const groups = SECTIONS.map((group) => ({ ...group, items: group.items.filter((item) => item.id !== "agent" || selected.member !== undefined) }));
  const dialog = useRef<HTMLDivElement>(null);
  useRestoreFocus(dialog);
  return (
    <div className="scrim" data-modal="settings" onMouseDown={(event) => {
      if (event.target !== event.currentTarget) return;
      event.preventDefault();
      uiState.closeSettings();
    }}>
      <div ref={dialog} className="modal" role="dialog" aria-modal="true" aria-label="Settings" tabIndex={-1} onKeyDown={keepFocusInside}>
        <nav className="modal-nav">
          <h2 data-settings-scope={selected.handle}>{agents.length > 1 ? `Settings · ${selected.name}` : "Settings"}</h2>
          {groups.map((group) => (
            <div key={group.group}>
              <div className="nav-group">{group.group}</div>
              {group.items.map((item) => {
                const combo = comboFor(`section-${item.id}`, config?.hotkeys);
                return (
                  <button
                    key={item.id}
                    className={`nav-item${ui.section === item.id ? " active" : ""}`}
                    data-section={item.id}
                    onClick={() => uiState.set({ section: item.id })}
                    onFocus={(event) => event.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" })}
                  >
                    <span style={{ color: item.color, display: "inline-flex" }}><Icon name={item.icon} /></span>
                    <span className="label">{item.label}</span>
                    <Kbd>{showCombo(combo).join("")}</Kbd>
                  </button>
                );
              })}
            </div>
          ))}
        </nav>
        <div className="modal-main" data-section-body={ui.section}>
          <button className="btn ghost modal-close" data-action="close-settings" onClick={() => uiState.closeSettings()} title="Close (Esc)">
            <Icon name="close" />
          </button>
          <Body />
        </div>
      </div>
    </div>
  );
}
