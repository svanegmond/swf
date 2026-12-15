import { Markdown } from "../../markdown.tsx";
import type { AgentSurfacePush, SurfaceBlock, SurfaceLeaf } from "../../../../shared/protocol.ts";

function LeafView({ block }: { block: SurfaceLeaf }) {
  switch (block.kind) {
    case "heading":
      return <h2 data-surface-heading>{block.text}</h2>;
    case "text":
      return <p data-surface-text>{block.text}</p>;
    case "fields":
      return (
        <table className="usage-table" data-surface-fields>
          <tbody>
            {block.rows.map((row, index) => (
              <tr key={index}>
                <td><strong>{row.label}</strong></td>
                <td>{row.value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      );
    case "markdown":
      return (
        <div data-surface-markdown>
          <Markdown source={block.markdown} />
        </div>
      );
    case "status":
      return (
        <p className="row" data-surface-status>
          <span className="chip" data-tone={block.tone}>{block.label}</span>
          {block.detail !== undefined ? <span className="dim" data-surface-detail>{block.detail}</span> : null}
        </p>
      );
    case "callout":
      return (
        <div className="card stack" data-surface-callout data-tone={block.tone}>
          {block.title !== undefined ? <div className="card-head"><h3>{block.title}</h3></div> : null}
          <Markdown source={block.markdown} />
        </div>
      );
    default: {
      const _exhaustive: never = block;
      return _exhaustive;
    }
  }
}

/** One Agent surface block; the collection Detail draws its text, heading, markdown, status, callout and section blocks with it too. */
export function SurfaceBlockView({ block }: { block: SurfaceBlock }) {
  if (block.kind !== "section") return <LeafView block={block} />;
  return (
    <section className="card stack" data-surface-section>
      <div className="card-head"><h3>{block.title}</h3></div>
      {block.blocks.map((leaf, index) => <LeafView key={index} block={leaf} />)}
    </section>
  );
}

export function SurfaceDocument({ document }: { document: AgentSurfacePush }) {
  if (document.blocks.length === 0) {
    return (
      <div className="empty" data-surface="empty">
        <strong>Nothing on the surface</strong>
        The document has no blocks.
      </div>
    );
  }
  return (
    <div className="stack" data-surface="document">
      {document.blocks.map((block, index) => <SurfaceBlockView key={index} block={block} />)}
    </div>
  );
}
