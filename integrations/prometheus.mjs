// Read-only Prometheus queries for diagnosis. PROMETHEUS_URL defaults to http://127.0.0.1:9090.
export default (sdk) => {
  const { str, opt } = sdk.schema;
  const base = (sdk.host.env.PROMETHEUS_URL ?? "http://127.0.0.1:9090").replace(/\/$/, "");
  const get = async (path, params) => {
    const response = await fetch(`${base}${path}?${new URLSearchParams(params)}`, { signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new Error(`Prometheus answered HTTP ${response.status}`);
    return response.json();
  };
  const text = (value) => JSON.stringify(value, null, 2).slice(0, 12_000);
  sdk.host.operation({
    name: "prom_query",
    description: "Run an instant PromQL query against Prometheus and return the result vector. Read-only.",
    args: { expr: str({ description: "PromQL expression" }), time: opt(str({ description: "RFC3339 or unix time; default now" })) },
    replay: "safe",
    run: async (args) => text((await get("/api/v1/query", { query: args.expr, ...(args.time ? { time: args.time } : {}) })).data),
  });
  sdk.host.operation({
    name: "prom_alerts",
    description: "List Prometheus's currently active alerts (name, state, labels, annotations).",
    args: {},
    replay: "safe",
    run: async () => text((await get("/api/v1/alerts", {})).data.alerts),
  });
  return {
    name: "prometheus",
    title: "Prometheus",
    description: "Read-only PromQL for diagnosis: prom_query (instant) and prom_alerts (firing alerts).",
    extension: sdk.defineExtension({ name: "prometheus" }),
  };
};
