import type { IncomingHttpHeaders } from "node:http";

type RouteRequest = { method: string; path: string; query: URLSearchParams; headers: IncomingHttpHeaders; body: Buffer; json(): unknown };
type RouteResponse = { status?: number; headers?: Record<string, string>; body?: string | object };
export type RouteHandler = (request: RouteRequest) => RouteResponse | void | Promise<RouteResponse | void>;

type Labelled = { labels?: Record<string, string>; value: number };
type Collect = () => number | Labelled[] | Promise<number | Labelled[]>;

const NAME = /^[a-zA-Z_:][a-zA-Z0-9_:]*$/;
const escapeLabel = (value: string) => value.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/"/g, '\\"');
const labelText = (labels?: Record<string, string>) => {
  const entries = Object.entries(labels ?? {});
  return entries.length === 0 ? "" : `{${entries.map(([key, value]) => `${key}="${escapeLabel(value)}"`).join(",")}}`;
};

/**
 * Who may read a series. `/metrics` answers a caller without a key with the public series only, so a series is private
 * unless its author says counts-only: a public series carries numbers, never content (see docs/factory-exporter.md).
 */
export type Exposure = "private" | "public";

/** A public series' label value: one short token (model ids such as `vendor/model:free` pass). Anything else (a title, a sentence, a path) is shown as `other`, whatever the author meant. */
const PUBLIC_LABEL_VALUE = /^[A-Za-z0-9_.:/+-]{1,64}$/;
const publicLabels = (labels?: Record<string, string>): Record<string, string> =>
  Object.fromEntries(Object.entries(labels ?? {}).map(([key, value]) => [key, PUBLIC_LABEL_VALUE.test(value) ? value : "other"]));

/** Prometheus text exposition, no client library: gauges collected on scrape and labelled counters. */
export class Metrics {
  #gauges: { name: string; help: string; collect: Collect; type: "gauge" | "counter"; exposure: Exposure }[] = [];
  #counters = new Map<string, { help: string; exposure: Exposure; values: Map<string, { labels: Record<string, string>; value: number }> }>();

  /** `type: "counter"` marks a collected value that only grows (a persisted total), so `increase()` reads it right across restarts. */
  gauge(name: string, help: string, collect: Collect, type: "gauge" | "counter" = "gauge", exposure: Exposure = "private"): void {
    if (!NAME.test(name)) throw new Error(`bad metric name ${name}`);
    this.#gauges.push({ name, help, collect, type, exposure });
  }

  counter(name: string, help: string, exposure: Exposure = "private"): { inc(labels?: Record<string, string>, by?: number): void } {
    if (!NAME.test(name)) throw new Error(`bad metric name ${name}`);
    const entry = this.#counters.get(name) ?? { help, exposure, values: new Map() };
    this.#counters.set(name, entry);
    return {
      inc(labels = {}, by = 1) {
        const key = JSON.stringify(labels);
        const current = entry.values.get(key) ?? { labels, value: 0 };
        current.value += by;
        entry.values.set(key, current);
      },
    };
  }

  /** `scope: "public"` renders the public series only, with label values held to `PUBLIC_LABEL_VALUE`. */
  async render(scope: "all" | "public" = "all"): Promise<string> {
    const lines: string[] = [];
    /** Sample lines for one series. Public scope can fold several label sets into one (`other`), so equal sets are summed: one line per set. */
    const sampleLines = (name: string, samples: Iterable<{ labels?: Record<string, string>; value: number }>) => {
      const sums = new Map<string, number>();
      for (const sample of samples) {
        const text = labelText(scope === "public" ? publicLabels(sample.labels) : sample.labels);
        sums.set(text, scope === "public" ? (sums.get(text) ?? 0) + sample.value : sample.value);
      }
      return [...sums].map(([text, value]) => `${name}${text} ${value}`);
    };
    for (const gauge of this.#gauges) {
      if (scope === "public" && gauge.exposure !== "public") continue;
      let samples: Labelled[];
      try {
        const result = await gauge.collect();
        samples = typeof result === "number" ? [{ value: result }] : result;
      } catch {
        continue; // a failing collector must not break the scrape
      }
      lines.push(`# HELP ${gauge.name} ${gauge.help}`, `# TYPE ${gauge.name} ${gauge.type}`);
      lines.push(...sampleLines(gauge.name, samples));
    }
    for (const [name, counter] of this.#counters) {
      if (scope === "public" && counter.exposure !== "public") continue;
      lines.push(`# HELP ${name} ${counter.help}`, `# TYPE ${name} counter`);
      lines.push(...sampleLines(name, counter.values.values()));
    }
    return `${lines.join("\n")}\n`;
  }
}

export class HostRegistry {
  readonly metrics = new Metrics();
  readonly routes = new Map<string, RouteHandler>();

  route(method: string, path: string, handler: RouteHandler): void {
    if (!path.startsWith("/x/")) throw new Error(`routes live under /x/, not ${path}`);
    this.routes.set(`${method.toUpperCase()} ${path}`, handler);
  }

  find(method: string, path: string): RouteHandler | undefined {
    return this.routes.get(`${method.toUpperCase()} ${path}`);
  }
}
