import { useRef } from "react";
import { comboFor, showCombo } from "../hotkeys.ts";
import { useConfig } from "../store.ts";
import { useTeam } from "../team.ts";
import { Icon, Kbd } from "../ui.tsx";
import { type SectionId, uiState, useUi } from "../uistate.ts";
import { keepFocusInside, useRestoreFocus } from "./focus-trap.ts";
import { SkillsSection } from "./skills-section.tsx";
import { KeysSection } from "./hotkeys-section.tsx";
import { ChromeSection, ThemeSection } from "./appearance-section.tsx";
import { ContextSection } from "./context-section.tsx";
import { CronSection } from "./cron-section.tsx";
import { HarnessSection } from "./harness-section.tsx";
import { ModelSection } from "./model-panel.tsx";
import { PromptSection } from "./prompt-section.tsx";
import { AgentSection, TeamSection } from "./team-section.tsx";
import { BehaviourSection } from "./behaviour-section.tsx";
import { AllKeysSection } from "./AllSettingsDetails.tsx";
import { DeploySection, SafetySection } from "./config-cards.tsx";
import { SECTION_GROUPS, sectionGroupOf, sectionItem } from "./sections.ts";

const BODY: Record<SectionId, () => JSX.Element | null> = {
  agent: AgentSection,
  context: ContextSection,
  model: ModelSection,
  prompt: PromptSection,
  skills: SkillsSection,
  harness: HarnessSection,
  team: TeamSection,
  cron: CronSection,
  behaviour: BehaviourSection,
  safety: SafetySection,
  deploy: DeploySection,
  all: AllKeysSection,
  theme: ThemeSection,
  chrome: ChromeSection,
  keys: KeysSection,
};

export function SettingsModal() {
  const ui = useUi();
  const config = useConfig("ui");
  const { selected } = useTeam();
  const Body = BODY[ui.section];
  const scope = sectionGroupOf(ui.section).scope;
  const foot = sectionItem(ui.section).foot;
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
          <h2>Settings</h2>
          {SECTION_GROUPS.map((group) => (
            <div key={group.scope} className="nav-scope" data-scope={group.scope}>
              <div className="nav-group">{group.scope === "agent" ? `${group.label} · ${selected.name}` : group.label}</div>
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
                    <Icon name={item.icon} />
                    <span className="label">{item.label}</span>
                    <Kbd>{showCombo(combo).join("")}</Kbd>
                  </button>
                );
              })}
            </div>
          ))}
        </nav>
        <div className="modal-main" data-section-body={ui.section} data-scope={scope}>
          <button className="btn ghost modal-close" data-action="close-settings" onClick={() => uiState.closeSettings()} title="Close (Esc)">
            <Icon name="close" />
          </button>
          <Body />
          {foot ? <p className="section-foot" data-section-foot>{foot}</p> : null}
        </div>
      </div>
    </div>
  );
}
