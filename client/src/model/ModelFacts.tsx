import { Fragment, useState } from "react";
import type { CatalogRow } from "../../../shared/catalog-types.ts";
import { Icon } from "../ui.tsx";
import { useCatalog } from "./catalog.ts";
import { monthYear, perMillion, shortName, tokens } from "./format.ts";

function Pills({ items }: { items: readonly string[] }) {
  return (
    <span className="pills">
      {items.map((item) => (
        <span key={item} className="pill">{item}</span>
      ))}
    </span>
  );
}

function Modalities({ row }: { row: CatalogRow }) {
  return (
    <span className="modalities">
      <Pills items={row.inputModalities} />
      <span className="dim">→</span>
      <Pills items={row.outputModalities} />
    </span>
  );
}

function PriceLines({ row }: { row: CatalogRow }) {
  const pricing = row.pricing;
  if (!pricing) return <span className="dim">unknown</span>;
  if (pricing.prompt === 0 && pricing.completion === 0) return <span>Free</span>;
  return (
    <span className="stack-tight">
      <span>
        {perMillion(pricing.prompt)} in · {perMillion(pricing.completion)} out
        {pricing.cacheRead !== null ? ` · ${perMillion(pricing.cacheRead)} cached in` : ""}
        <span className="dim"> per M tokens</span>
      </span>
      {pricing.longPrompt ? (
        <span>
          <span className="dim">above {tokens(pricing.longPrompt.aboveTokens)} prompt: </span>
          {perMillion(pricing.longPrompt.prompt)} in · {perMillion(pricing.longPrompt.completion)} out
        </span>
      ) : null}
      {pricing.webSearch !== null ? (
        <span>
          <span className="dim">web search </span>${+(pricing.webSearch * 1000).toFixed(2)}
          <span className="dim"> / 1k searches</span>
        </span>
      ) : null}
    </span>
  );
}

/** What a model can do, as pills: tools, structured output, and its reasoning efforts. */
function capabilities(row: CatalogRow): string[] {
  return [
    ...(row.tools ? ["tools"] : []),
    ...(row.parameters.includes("structured_outputs") ? ["structured output"] : []),
    ...(row.reasoning.supported ? [row.reasoning.supportedEfforts.length > 0 ? `reasoning: ${row.reasoning.supportedEfforts.join(" ")}` : "reasoning"] : []),
  ];
}

/** Hover card for a model ref: chip, preset rows. `effort` is the config's current effort, when there is one. */
export function ModelTip({ modelRef, row, effort }: { modelRef: string; row: CatalogRow | undefined; effort?: string }) {
  const loading = useCatalog().rows === null;
  if (!row) {
    return (
      <div className="model-tip">
        <div className="model-tip-name">{shortName(undefined, modelRef)}</div>
        <div className="mono dim small">{modelRef}</div>
        <hr />
        {loading ? (
          <div className="dim">Loading model facts…</div>
        ) : (
          <>
            <div>Not in the model catalog.</div>
            <div className="dim">No configured provider lists this model.</div>
          </>
        )}
      </div>
    );
  }
  const efforts = row.reasoning.supportedEfforts;
  return (
    <div className="model-tip">
      <div className="model-tip-name">{shortName(row, modelRef)}</div>
      <div className="mono dim small">{modelRef}</div>
      <hr />
      <dl className="facts">
        <dt>Context</dt>
        <dd>
          {tokens(row.contextLength) || "unknown"}
          {row.maxCompletionTokens ? ` · ${tokens(row.maxCompletionTokens)} out` : ""}
        </dd>
        <dt>Modalities</dt>
        <dd><Modalities row={row} /></dd>
        <dt>Price</dt>
        <dd><PriceLines row={row} /></dd>
        {row.reasoning.supported ? (
          <>
            <dt>Reasoning</dt>
            <dd>
              {effort ?? "—"}
              {efforts.length > 0 ? <span className="dim"> ({efforts.join(" · ")})</span> : null}
            </dd>
          </>
        ) : null}
        {row.agenticScore !== null ? (
          <>
            <dt>Agentic</dt>
            <dd>{row.agenticScore}</dd>
          </>
        ) : null}
        {!row.tools ? (
          <>
            <dt>Tools</dt>
            <dd>no</dd>
          </>
        ) : null}
      </dl>
    </div>
  );
}

/** Display groups for a model's supported request parameters. Unlisted parameters land in Other. */
const PARAMETER_GROUPS: { group: string; parameters: string[] }[] = [
  {
    group: "Sampling",
    parameters: ["temperature", "seed", "top_p", "frequency_penalty", "top_k", "presence_penalty", "repetition_penalty", "logit_bias", "min_p", "top_a"],
  },
  {
    group: "Output",
    parameters: ["max_tokens", "response_format", "structured_outputs", "stop", "logprobs", "top_logprobs", "verbosity", "max_completion_tokens", "prediction"],
  },
  { group: "Tools", parameters: ["tools", "tool_choice", "parallel_tool_calls", "web_search_options"] },
  { group: "Reasoning", parameters: ["include_reasoning", "reasoning", "reasoning_effort"] },
];

function groupParameters(parameters: readonly string[]): { group: string; parameters: string[] }[] {
  const groups = PARAMETER_GROUPS.map(({ group, parameters: order }) => ({ group, parameters: order.filter((name) => parameters.includes(name)) }));
  const known = new Set(PARAMETER_GROUPS.flatMap((entry) => entry.parameters));
  groups.push({ group: "Other", parameters: parameters.filter((name) => !known.has(name)) });
  return groups.filter((entry) => entry.parameters.length > 0);
}

/** Rows of the facts grid: a toggle row, then one row per parameter group when open. */
function Parameters({ row }: { row: CatalogRow }) {
  const [open, setOpen] = useState(false);
  if (row.parameters.length === 0) return null;
  return (
    <>
      <dt>Parameters</dt>
      <dd>
        <button type="button" className="model-params-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
          {row.parameters.length} supported
          <Icon name={open ? "down" : "chevron"} size={13} />
        </button>
      </dd>
      {open
        ? groupParameters(row.parameters).map(({ group, parameters }) => (
            <Fragment key={group}>
              <dt>{group}</dt>
              <dd className="model-params-values mono small">
                {parameters.map((name) => (Object.hasOwn(row.parameterDefaults, name) ? `${name} = ${String(row.parameterDefaults[name])}` : name)).join(" · ")}
              </dd>
            </Fragment>
          ))
        : null}
    </>
  );
}

/** Past about two lines of the Browse row, the description clamps and offers more. */
const DESCRIPTION_CLAMP_CHARS = 180;

/** Everything the catalog knows about a model, for an expanded Browse row. */
export function ModelDetail({ row }: { row: CatalogRow }) {
  const [more, setMore] = useState(false);
  const can = capabilities(row);
  return (
    <div className="model-detail">
      {row.expiresAt ? (
        <div className="model-expires">
          <Icon name="warn" size={13} /> Retires {row.expiresAt}
        </div>
      ) : null}
      <div className="mono dim small">
        {row.ref}
        {row.aliasTarget ? ` → ${row.aliasTarget}` : ""}
      </div>
      {row.description ? (
        <div>
          <p className={more ? "model-description" : "model-description clamped"}>{row.description}</p>
          {row.description.length > DESCRIPTION_CLAMP_CHARS ? (
            <button type="button" className="link small" data-action="description-more" onClick={() => setMore(!more)}>{more ? "less" : "more"}</button>
          ) : null}
        </div>
      ) : null}
      <dl className="facts">
        <dt>In</dt>
        <dd><Pills items={row.inputModalities} /></dd>
        <dt>Out</dt>
        <dd><Pills items={row.outputModalities} /></dd>
        {can.length > 0 ? (
          <>
            <dt>Can</dt>
            <dd><Pills items={can} /></dd>
          </>
        ) : null}
        <dt>Context</dt>
        <dd>
          {tokens(row.contextLength) || "unknown"}
          {row.maxCompletionTokens ? ` · ${tokens(row.maxCompletionTokens)} max output` : ""}
        </dd>
        <dt>Price</dt>
        <dd><PriceLines row={row} /></dd>
        {row.knowledgeCutoff ? (
          <>
            <dt>Knowledge</dt>
            <dd>to {monthYear(row.knowledgeCutoff)}</dd>
          </>
        ) : null}
        {row.created ? (
          <>
            <dt>Released</dt>
            <dd>{monthYear(row.created)}</dd>
          </>
        ) : null}
        {row.moderated ? (
          <>
            <dt>Moderated</dt>
            <dd>yes</dd>
          </>
        ) : null}
        {row.huggingFaceId ? (
          <>
            <dt>Open weights</dt>
            <dd>
              <a href={`https://huggingface.co/${row.huggingFaceId}`} target="_blank" rel="noreferrer">{row.huggingFaceId}</a>
            </dd>
          </>
        ) : null}
        <Parameters row={row} />
      </dl>
    </div>
  );
}
