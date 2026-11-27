// Alertmanager webhook: POST /x/alertmanager hands each firing alert to the factory as an input. The alert's fingerprint
// and start time are the request ID, so a repeated notification collapses into one run (pi-durable dedupes submissions).
// Point Alertmanager at it:
//   receivers: [{ name: swf, webhook_configs: [{ url: http://127.0.0.1:4900/x/alertmanager, send_resolved: true,
//                http_config: { authorization: { credentials_file: /etc/prometheus/secrets/swf-key.txt } } }] }]
// The agent is asked for a read-only diagnosis and a page.
const INSTRUCTIONS =
  "Diagnose this alert read-only. Query Prometheus (prom_query, prom_alerts) and read-only commands only. " +
  "Write what you find to the page Incidents/{DATE}-{ALERT}.md (update it if it exists): what fired, what the evidence says, likely cause, impact. " +
  "Do not change anything. If an action would help, state the exact action, its risk, how to roll it back and how to verify it, and ask before doing it.";

export default (sdk) => {
  const host = sdk.host;
  if (!host) throw new Error("needs the host seam");
  host.route("POST", "/x/alertmanager", async (req) => {
    const payload = req.json();
    const alerts = Array.isArray(payload?.alerts) ? payload.alerts : [];
    let accepted = 0;
    for (const alert of alerts) {
      const labels = alert.labels ?? {};
      const name = labels.alertname ?? "alert";
      const meta = { alertname: name, severity: labels.severity ?? "", instance: labels.instance ?? "", fingerprint: alert.fingerprint ?? "", status: alert.status };
      if (alert.status === "resolved") {
        await host.root.submit({ type: "write", entry: { kind: "swf.alert-resolved", data: meta }, requestId: `alert-resolved:${alert.fingerprint}:${alert.endsAt}` }, host.context);
        continue;
      }
      const date = String(alert.startsAt ?? new Date().toISOString()).slice(0, 10);
      const lines = [
        `ALERT FIRING: ${name}${labels.severity ? ` (${labels.severity})` : ""}${labels.instance ? ` on ${labels.instance}` : ""}`,
        alert.annotations?.summary ? `Summary: ${alert.annotations.summary}` : "",
        alert.annotations?.description ? `Description: ${alert.annotations.description}` : "",
        `Since: ${alert.startsAt ?? "unknown"}`,
        `Labels: ${JSON.stringify(labels)}`,
        alert.generatorURL ? `Source: ${alert.generatorURL}` : "",
        "",
        (host.env.SWF_ALERT_INSTRUCTIONS ?? INSTRUCTIONS).replaceAll("{DATE}", date).replaceAll("{ALERT}", name),
      ].filter((line, index) => line !== "" || index > 5);
      await host.root.submit(
        { type: "input", content: lines.join("\n"), requestId: `alert:${alert.fingerprint}:${alert.startsAt}`, whenBusy: "followUp", entry: { kind: "swf.alert", data: meta } },
        host.context,
      );
      accepted++;
    }
    return { body: { accepted, received: alerts.length } };
  });
  return {
    name: "alertmanager",
    title: "Alertmanager webhook",
    description: "POST /x/alertmanager turns each firing alert into a read-only diagnosis run, deduplicated by fingerprint. Add the prometheus extension so the agent can query.",
    extension: sdk.defineExtension({ name: "alertmanager" }),
  };
};
