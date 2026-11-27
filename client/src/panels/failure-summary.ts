// OpenRouter error bodies (see openrouter.ai/docs/api-reference/errors):
//   { error: { code, message, metadata: { error_type, provider_code, remedy_hint, ... } }, request_id }
// Anthropic-skin bodies wrap the same error as { type: "error", error: { type, message, error_type } }.
// `error_type` is the field OpenRouter says to rely on across skins.

export type ProviderError = {
  code?: number;
  errorType?: string;
  providerCode?: string;
  message: string;
  requestId?: string;
  remedy?: string;
};

const PREFIXED = /^(?:error:\s*)?(\d{3}):?\s+/;
const MAX = 400;
const LINES = 3;

export function parseProviderError(detail: string): ProviderError | undefined {
  const prefix = PREFIXED.exec(detail);
  const prefixCode = prefix ? Number(prefix[1]) : undefined;
  const payload = parseJson(prefix ? detail.slice(prefix[0].length) : detail);
  if (!isRecord(payload)) return undefined;
  const error = isRecord(payload.error) ? payload.error : payload;
  const metadata = isRecord(error.metadata) ? error.metadata : {};
  const message = str(error.message);
  if (message === undefined) return undefined;

  return {
    code: num(error.code) ?? num(payload.status) ?? prefixCode,
    errorType: str(error.error_type) ?? str(metadata.error_type) ?? str(error.type),
    providerCode: str(metadata.provider_code),
    message: leadingLines(message),
    requestId: str(payload.request_id),
    remedy: str(metadata.remedy_hint),
  };
}

export function failureSummary(detail: string): string {
  const parsed = parseProviderError(detail);
  if (parsed) {
    const label = [parsed.code, parsed.errorType].filter((part) => part !== undefined).join(" ");
    return bound(label ? `error: ${label}: ${parsed.message}` : parsed.message);
  }
  return bound(leadingLines(detail));
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function num(value: unknown): number | undefined {
  return typeof value === "number" ? value : undefined;
}

function leadingLines(text: string): string {
  return text.split(/\r?\n/, LINES).join("\n");
}

function bound(line: string): string {
  if (line.length <= MAX) return line;
  const cutoff = MAX - 3;
  const crossingUrl = [...line.matchAll(/https?:\/\/[^\s<>"']+/g)].find(
    (match) => match.index < cutoff && match.index + match[0].length > cutoff,
  );
  return `${line.slice(0, crossingUrl?.index ?? cutoff)}…`;
}
