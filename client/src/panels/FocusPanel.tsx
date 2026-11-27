import { Bar } from "../bars.tsx";
import { useResolvedFocus } from "../focus/resolve-focus.tsx";

export function FocusPanel() {
  const target = useResolvedFocus();
  return (
    <section className="panel focus" data-panel="focus">
      <Bar name="center" />
      <div className="focus-body" key={target.key}>{target.body}</div>
    </section>
  );
}
