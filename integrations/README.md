# Integrations

Integrations are optional modules in `integrations/`. Copy a module into a factory workspace, configure it, then enable it in Settings.

```bash
npm run integrations -- prometheus --to /path/to/factory
```

| Module | Purpose | Configuration |
| --- | --- | --- |
| `mcp` | Connect to remote Model Context Protocol servers. | Add servers under `extensionSettings.mcp.servers`. Store header credentials in the factory credential store. |
| `gmail` | Search and manage Gmail messages and drafts. | Set `SWF_EGRESS_URL` and `SWF_EGRESS_KEY`. Grant the required Google permissions in [egress-router](https://github.com/svanegmond/egress-router). |
| `drive` | Search, upload, move, and share Drive files. | Set `SWF_EGRESS_URL` and `SWF_EGRESS_KEY`. Grant the required Google permissions in the router. |
| `fleet` | Call other SWF factories. | Configure target origins and store each target's bearer credential. |
| `prometheus` | Query Prometheus metrics. | Set `PROMETHEUS_URL`. |
| `alertmanager` | Start a read-only diagnosis run for each firing Alertmanager alert. | Point a webhook receiver at `/x/alertmanager`. Add `SWF_ALERT_INSTRUCTIONS` when alerts need extra context. Enable Prometheus to give the agent query tools. |
| `receipts` | Send a run summary to an HTTP endpoint. | Set `SWF_RECEIPT_URL` and `SWF_RECEIPT_TOKEN`. |
| `audit` | Record committed entries as JSONL. | Set `SWF_AUDIT_DIR` when you want an audit file. |
| `browser-use` | Open pages in Chromium inside a separate container. | Install Docker Compose v2. See [Browser container](../container/README.md). |

Restart the factory after you copy a module or change its configuration. The Google modules register only tools allowed by the router's grants. A router outage leaves the factory running without those tools.

For remote MCP setup, add a server row in `.swf/settings.json` and connect its header credential in Settings. Do not put bearer values in the settings file.
