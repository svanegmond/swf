/** Display groups for a model's supported request parameters. Unlisted parameters land in Other. */
export const PARAMETER_GROUPS: { group: string; parameters: string[] }[] = [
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

/** The model's parameters in group order; empty groups are omitted. */
export function groupParameters(parameters: readonly string[]): { group: string; parameters: string[] }[] {
  const groups = PARAMETER_GROUPS.map(({ group, parameters: order }) => ({ group, parameters: order.filter((name) => parameters.includes(name)) }));
  const known = new Set(PARAMETER_GROUPS.flatMap((entry) => entry.parameters));
  groups.push({ group: "Other", parameters: parameters.filter((name) => !known.has(name)) });
  return groups.filter((entry) => entry.parameters.length > 0);
}
