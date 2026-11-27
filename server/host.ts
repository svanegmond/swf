import type { IncomingHttpHeaders } from "node:http";

export type RouteRequest = { method: string; path: string; query: URLSearchParams; headers: IncomingHttpHeaders; body: Buffer; json(): unknown };
export type RouteResponse = { status?: number; headers?: Record<string, string>; body?: string | object };
export type RouteHandler = (request: RouteRequest) => RouteResponse | void | Promise<RouteResponse | void>;

type Labelled = { labels?: Record<string, string>; value: number };
type Collect = () => number | Labelled[] | Promise<number | Labelled[]>;

const NAME = /^[a-zA-Z_:][a-zA-Z0-9_:]*$/;
const escapeLabel = (value: string) => value.replace(/\\/g, "\\\\").replace(/\n/g, "\\n").replace(/"/g, '\\"');
const labelText = (labels?: Record<string, string>) => {
  const entries = Object.entries(labels ?? {});
  return entries.length === 0 ? "" : `{${entries.map(([key, value]) => `${key}="${escapeLabel(value)}"`).join(",")}}`;
};

/** Prometheus text exposition, no client library: gauges collected on scrape and labelled counters. */
export class Metrics {
  #gauges: { name: string; help: string; collect: Collect }[] = [];
  #counters = new Map<string, { help: string; values: Map<string, { labels: Record<string, string>; value: number }> }>();

  gauge(name: string, help: string, collect: Collect): void {
    if (!NAME.test(name)) throw new Error(`bad metric name ${name}`);
    this.#gauges.push({ name, help, collect });
  }

  counter(name: string, help: string): { inc(labels?: Record<string, string>, by?: number): void } {
    if (!NAME.test(name)) throw new Error(`bad metric name ${name}`);
    const entry = this.#counters.get(name) ?? { help, values: new Map() };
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

  async render(): Promise<string> {
    const lines: string[] = [];
    for (const gauge of this.#gauges) {
      let samples: Labelled[];
      try {
        const result = await gauge.collect();
        samples = typeof result === "number" ? [{ value: result }] : result;
      } catch {
        continue; // a failing collector must not break the scrape
      }
      lines.push(`# HELP ${gauge.name} ${gauge.help}`, `# TYPE ${gauge.name} gauge`);
      for (const sample of samples) lines.push(`${gauge.name}${labelText(sample.labels)} ${sample.value}`);
    }
    for (const [name, counter] of this.#counters) {
      lines.push(`# HELP ${name} ${counter.help}`, `# TYPE ${name} counter`);
      for (const { labels, value } of counter.values.values()) lines.push(`${name}${labelText(labels)} ${value}`);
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
