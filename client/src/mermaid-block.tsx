import { useEffect, useRef, useState, useSyncExternalStore } from "react";

type Mermaid = (typeof import("mermaid"))["default"];

/** The mermaid package is large: it loads the first time a diagram is on screen, never for pages without one. */
let loader: Promise<Mermaid> | undefined;
class LoadFailure extends Error {}
/** A failed load is not cached, and says what to do: a tab older than the running build asks for chunks that no longer exist. */
function loadMermaid(): Promise<Mermaid> {
  loader ??= import("mermaid").then(
    (module) => module.default,
    () => {
      loader = undefined;
      throw new LoadFailure("The diagram renderer did not load. The app was probably updated since this page opened.");
    },
  );
  return loader;
}

function subscribeTheme(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return () => observer.disconnect();
}
const themeName = () => document.documentElement.dataset.theme ?? "";

/** A CSS variable as the browser resolves it (rgb), so mermaid's colour maths never sees `color-mix()` or `var()`. */
function appColour(name: string): string {
  const probe = document.createElement("span");
  probe.style.color = `var(${name})`;
  probe.style.display = "none";
  document.body.append(probe);
  const colour = getComputedStyle(probe).color;
  probe.remove();
  return colour;
}

/** `rgb(r, g, b)` as #rrggbb: xyChart's palette is one comma-separated string, which rgb() would split. */
function hex(rgb: string): string {
  const [r = 0, g = 0, b = 0] = rgb.match(/\d+(?:\.\d+)?/g)?.map(Number) ?? [];
  return `#${[r, g, b].map((n) => Math.round(n).toString(16).padStart(2, "0")).join("")}`;
}

function themeVariables(): Record<string, string | Record<string, string>> {
  const bg = appColour("--bg");
  const card = appColour("--bg-card");
  const elev = appColour("--bg-elev");
  const fg = appColour("--fg");
  const dim = appColour("--fg-dim");
  const accent = appColour("--accent");
  const border = appColour("--border");
  return {
    darkMode: "true",
    background: bg,
    fontFamily: "inherit",
    primaryColor: card,
    primaryTextColor: fg,
    primaryBorderColor: accent,
    secondaryColor: elev,
    tertiaryColor: bg,
    lineColor: dim,
    textColor: fg,
    mainBkg: card,
    nodeBorder: accent,
    clusterBkg: elev,
    clusterBorder: border,
    edgeLabelBackground: bg,
    noteBkgColor: elev,
    noteTextColor: fg,
    noteBorderColor: border,
    xyChart: {
      backgroundColor: bg,
      titleColor: fg,
      plotColorPalette: hex(accent),
      xAxisLabelColor: dim,
      xAxisTitleColor: dim,
      xAxisTickColor: dim,
      xAxisLineColor: border,
      yAxisLabelColor: dim,
      yAxisTitleColor: dim,
      yAxisTickColor: dim,
      yAxisLineColor: border,
    },
  };
}

let renders = 0;

/**
 * A ```mermaid fence. It shows as a plain code block until its diagram is rendered, and stays one (with the parse
 * error under it) when the source does not parse. Rendering waits until the block is on screen.
 */
export function MermaidBlock({ source }: { source: string }) {
  const holder = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(() => typeof IntersectionObserver === "undefined");
  const [result, setResult] = useState<{ svg: string } | { error: string; reload?: boolean } | null>(null);
  const theme = useSyncExternalStore(subscribeTheme, themeName);

  useEffect(() => {
    const node = holder.current;
    if (seen || !node) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setSeen(true);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [seen]);

  useEffect(() => {
    if (!seen) return;
    let cancelled = false;
    void (async () => {
      try {
        const mermaid = await loadMermaid();
        mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme: "base", themeVariables: themeVariables(), suppressErrorRendering: true });
        const { svg } = await mermaid.render(`mermaid-${renders++}`, source);
        if (!cancelled) setResult({ svg });
      } catch (err) {
        if (!cancelled) setResult({ error: err instanceof Error ? err.message : String(err), reload: err instanceof LoadFailure });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [seen, source, theme]);

  if (result && "svg" in result) {
    return <div ref={holder} className="md-mermaid" data-mermaid="ready" dangerouslySetInnerHTML={{ __html: result.svg }} />;
  }
  return (
    <div ref={holder} className="md-mermaid" data-mermaid={result ? "error" : "pending"}>
      <pre data-lang="mermaid">
        <code>{source}</code>
      </pre>
      {result ? (
        <p className="md-mermaid-error small err-text" role="alert">
          {result.error}
          {"reload" in result && result.reload ? (
            <>
              {" "}
              <button type="button" className="btn sm ghost" onClick={() => location.reload()}>Reload</button>
            </>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}
