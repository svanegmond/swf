import { store, useApp, useConfig } from "../store.ts";
import { isSelectedView } from "./model.ts";
import { projectCast } from "./view-registry.ts";

export function CastStrip() {
  const app = useApp();
  const configured = useConfig<{ cast?: string[] }>("ui")?.cast ?? [];
  const views = projectCast(configured);
  if (views.length === 0) return null;
  return (
    <nav className="cast-strip" aria-label="Views">
      {views.map((view) => {
        const current = isSelectedView(app.selection, view.id);
        return (
          <button
            key={view.id}
            type="button"
            className={`btn sm ghost${current ? " active" : ""}`}
            data-cast={view.id}
            aria-current={current ? "true" : undefined}
            onClick={() => store.select({ kind: "view", id: view.id })}
          >
            {view.castLabel}
          </button>
        );
      })}
    </nav>
  );
}
