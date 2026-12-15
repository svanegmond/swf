import { Bar } from "../bars.tsx";
import { useViewerBody } from "../viewer/resolve.tsx";

/** The Detail: what the Navigator picked, read left of Talk. Back and forward walk what it showed. */
export function ViewerPanel() {
  const shown = useViewerBody();
  return (
    <section className="panel focus" data-panel="focus">
      <Bar name="center" />
      <div className="focus-body" key={shown.key}>{shown.body}</div>
    </section>
  );
}
