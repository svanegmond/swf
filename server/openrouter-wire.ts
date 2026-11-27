/** Wire shape for OpenRouter GET /models items. */
export interface OpenRouterWireModel {
  readonly id: string;
  readonly name?: string | null;
  readonly created?: number | null;
  readonly description?: string | null;
  readonly knowledge_cutoff?: string | null;
  readonly expiration_date?: string | null;
  readonly hugging_face_id?: string | null;
  readonly default_parameters?: Record<string, unknown> | null;
  readonly context_length?: number | null;
  readonly top_provider?: {
    readonly context_length?: number | null;
    readonly max_completion_tokens?: number | null;
    readonly is_moderated?: boolean | null;
  } | null;
  readonly pricing?: Record<string, unknown> | null;
  readonly supported_parameters?: readonly string[] | null;
  readonly architecture?: {
    readonly modality?: string | null;
    readonly input_modalities?: readonly string[] | null;
    readonly output_modalities?: readonly string[] | null;
  } | null;
  readonly reasoning?: {
    readonly mandatory?: boolean;
    readonly supported_efforts?: readonly string[];
    readonly default_effort?: string;
  } | null;
  /** Third-party scores. Only artificial_analysis.agentic_index is read. A `~` alias carries none of its own. */
  readonly benchmarks?: {
    readonly artificial_analysis?: { readonly agentic_index?: number | null } | null;
  } | null;
  /** Set on `~vendor/x-latest` aliases: the model the alias currently points at. */
  readonly alias_target?: { readonly slug?: string | null } | null;
}

export interface OpenRouterModelsResponse {
  readonly data: readonly OpenRouterWireModel[];
}
