import { resolveSeat } from "../../../shared/model-config.ts";
import { uiState } from "../uistate.ts";
import { useTeam } from "../team.ts";
import { useModelSettings } from "./model-settings.ts";

/** A subagent root runs on Lead's helpers preset, set at spawn; this chip does not rewrite it. */
export function AgentRootModelChip() {
  const models = useModelSettings();
  const { lead } = useTeam();
  if (!models || models.presets.length === 0) return null;
  const { helpers } = resolveSeat(models, lead);
  return (
    <button type="button" className="model-chip" data-action="agent-root-model" title={`This subagent runs on preset “${helpers.slug}”, Lead’s helpers preset. Change it in Settings → Model.`} onClick={() => uiState.openSettings("model")}>
      <span className="mono">{helpers.slug}</span>
      <span className="dim">· subagent</span>
    </button>
  );
}
