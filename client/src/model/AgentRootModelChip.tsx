import { matchPreset } from "../../../shared/model-config.ts";
import { uiState } from "../uistate.ts";
import { shortName } from "./format.ts";
import { useCatalog } from "./catalog.ts";
import { useModelSettings } from "./model-settings.ts";

/** Subagent roots use the child agent configured at spawn; this chip does not rewrite Lead's active model. */
export function AgentRootModelChip() {
  const models = useModelSettings();
  const catalog = useCatalog();
  if (!models) return null;
  const slug = models.subagent;
  const preset = slug === undefined ? undefined : models.presets.find((entry) => entry.slug === slug);
  const config = preset?.config ?? models.active;
  const row = catalog.byRef.get(config.ref);
  const match = preset ? { preset, effortDiffers: false } : matchPreset(config, models.presets);
  const label = preset ? preset.slug : shortName(row, config.ref);
  const title = preset
    ? `This subagent runs on preset “${slug}”. Change it in Settings → Model → Subagents.`
    : "This subagent runs on Lead’s chat model from spawn. Set a subagent preset in Settings → Model.";
  return (
    <button type="button" className="model-chip" data-action="agent-root-model" title={title} onClick={() => uiState.openSettings("model")}>
      <span className={match ? "mono" : undefined}>{label}</span>
      <span className="dim">· subagent</span>
    </button>
  );
}