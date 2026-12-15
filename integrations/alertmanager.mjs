// Alertmanager webhook: POST /x/alertmanager hands each firing alert to the factory as an input. The alert's fingerprint
// and start time are the request ID, so a repeated notification collapses into one run (pi-durable dedupes submissions).
// Point Alertmanager at it:
//   receivers: [{ name: swf, webhook_configs: [{ url: http://127.0.0.1:4900/x/alertmanager, send_resolved: true,
//                http_config: { authorization: { credentials_file: /etc/prometheus/secrets/swf-key.txt } } }] }]
// The agent is asked for a read-only diagnosis and one work item (set SWF_ALERT_INSTRUCTIONS to replace that ask). The alert goes to Lead unless extensionSettings.alertmanager.seat names
// another team seat, which then receives it; a seat that cannot be found fails the request, so Alertmanager retries.
const INSTRUCTIONS =
  "Diagnose this alert read-only: prom_query, prom_alerts and read-only commands. " +
  "File one work item for {ALERT} and the instance: add the new evidence to an open match, else file a new work item labelled with the repo that owns the fix, " +
  "leading with impact, then each query and its value, then one done-when. Change nothing else. " +
  "If an action would help, give the exact action, its risk, rollback and check, and ask before doing it.";

export default (sdk) => {
  const host = sdk.host;
  if (!host) throw new Error("needs the host seam");
  const target = async () => {
    const seat = host.store.settings().extensionSettings?.alertmanager?.seat;
    return seat === undefined ? host.root : host.seat(seat);
  };
  host.route("POST", "/x/alertmanager", async (req) => {
    const payload = req.json();
    const conversation = await target();
    const alerts = Array.isArray(payload?.alerts) ? payload.alerts : [];
    let accepted = 0;
    for (const alert of alerts) {
      const labels = alert.labels ?? {};
      const name = labels.alertname ?? "alert";
      const meta = { alertname: name, severity: labels.severity ?? "", instance: labels.instance ?? "", fingerprint: alert.fingerprint ?? "", status: alert.status };
      if (alert.status === "resolved") {
        await conversation.submit({ type: "write", entry: { kind: "swf.alert-resolved", data: meta }, requestId: `alert-resolved:${alert.fingerprint}:${alert.endsAt}` }, host.context);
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
      await conversation.submit(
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
    settings: sdk.schema.obj({
      seat: sdk.schema.opt(sdk.schema.str({ description: "Handle of the team seat that receives alerts, such as monitor. Unset means Lead, the root conversation." })),
    }),
    extension: sdk.defineExtension({ name: "alertmanager" }),
  };
};
