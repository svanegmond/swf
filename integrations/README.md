# Integrations

Optional modules you can attach to a factory. Each one is a single file. Copy it in, set env, restart, then flip the switch under Settings → Harness.

Install modules with:

```bash
npm run integrations -- prometheus audit --to /path/to/factory
```

| Module | What you get | Env |
| --- | --- | --- |
| MCP | `<name>-tools_search`, `<name>-tools_describe`, and `<name>-tools_call` for each row in `extensionSettings.mcp.servers`, plus each exposed tool, and the server's own instructions in the `mcp` prompt section | Header values, from a stored credential or an env variable named by each row. See below. |
| Gmail | Search, read, label, draft, archive, trash and send mail, with attachments. Operations: `gmail_search`, `gmail_read`, `gmail_save_attachment`, `gmail_labels`, `gmail_add_labels`, `gmail_remove_labels`, `gmail_create_label`, `gmail_draft`, `gmail_drafts` and `gmail_send`, each present only when the router grant holds its word (read, label, drafts, send). | `SWF_EGRESS_URL`, `SWF_EGRESS_KEY`. Needs a router egressor with a Google grant. Setup below. |
| Drive | Upload and convert files (csv to Sheet), save or export them (Sheet to xlsx), search, make folders, move, rename, trash, share and unshare. Operations: `drive_upload`, `drive_save`, `drive_search`, `drive_mkdir`, `drive_move`, `drive_trash`, `drive_share` and `drive_unshare`, each present only when the router grant holds its word (read, write, share). | `SWF_EGRESS_URL`, `SWF_EGRESS_KEY`. Needs a router egressor with a Google grant. Setup below. |
| Fleet | `fleet_list`, `fleet_call` and `fleet_board` against other factories' `/ws` | A bearer per target, named in settings and stored in the credentials file. See below. |
| Prometheus | Read-only queries and alerts | `PROMETHEUS_URL` |
| Alertmanager | Firing alerts become diagnosis runs | `SWF_ALERT_INSTRUCTIONS` (optional) |
| Receipts | POST a run summary when tools were used | `SWF_RECEIPT_URL`, `SWF_RECEIPT_TOKEN` |
| Audit | Append-only JSONL of committed entries | `SWF_AUDIT_DIR` (optional) |

Files that start with `_` are shared helpers, not modules. Each Google operation uses the same name as an agent tool and a browser method.

## Add a remote MCP server

Copy `mcp` into the factory, then add a row under `extensionSettings.mcp.servers` in `.swf/settings.json`. The header value is never in settings.

```bash
npm run integrations -- mcp --to /path/to/factory
```

```json
{
  "extensionSettings": {
    "mcp": {
      "servers": [
        {
          "name": "notes",
          "url": "http://127.0.0.1:65020/mcp",
          "headers": {
            "Authorization": { "credential": "notes" }
          },
          "expose": ["remember", "recall"],
          "deny": ["reveal_*"]
        }
      ]
    }
  }
}
```

Restart the factory after you change the row. Then open Settings, Tools, paste the whole header value (for a bearer token, include the word Bearer) on the row under Remote MCP, and press Connect. Connect checks the value with the server, stores it in the factory's credentials file (`SWF_CREDENTIALS_FILE`), and reconnects without a restart. It reports the tool count or the exact error.

The agent then has `notes-tools_search`, `notes-tools_describe`, and `notes-tools_call`, plus `notes-remember` and `notes-recall` with the server's own schemas. A row name holds no dash, so the first dash separates the row from the tool. The `mcp` prompt section maps the server's tool names to these. Denied tools are hidden from search and describe and refused by call. `config_describe` explains each field.

A header may instead read `{ "env": "NAME" }` from the host environment. That value changes only with a restart.

Another server is another object in `servers`. It does not need another module. The URL is `http` or `https` and has no user or password.

## GBrain

**Cold start:** [`integrations/gbrain.md`](gbrain.md) (checklists, Laneway status, mistakes).

GBrain is two systems. This integration covers **only the factory side** (MCP into the running brain). The **brain process** on the same or another host keeps its own secrets and model config; SWF does not manage those.

| Plane | Who | Secrets & config |
| --- | --- | --- |
| **Factory** (this module) | `swf@…` | MCP bearer in `SWF_CREDENTIALS_FILE` (`swf:gbrain` typical name). Row in `.swf/settings.json`. No brain LLM keys in `/etc/swf/<instance>.env`. |
| **Brain** (`gbrain serve`) | `gbrain` service user | `$GBRAIN_HOME/deploy/env` (0600, host-only, never Git): operator-maintained on the host (Ansible creates an empty stub only). Put embeddings keys here (e.g. OpenRouter) and any dream/synthesis provider keys (e.g. OpenCode router). Pin models with `gbrain config set` (`models.dream.*`). Restart brain serve after `deploy/env` changes—not the factory. |

Mint the MCP client on the brain host (`gbrain auth create … --scopes read,write`). In the factory: install `mcp`, add a row, paste `Bearer …` on Connect, reload after changing `expose`.

**Typical row** (loopback brain on the factory host):

```json
{
  "name": "gbrain",
  "url": "http://127.0.0.1:65020/mcp",
  "headers": { "Authorization": { "credential": "gbrain" } },
  "expose": ["remember", "get_page"],
  "deny": ["reveal_*"]
}
```

Tune `expose` to the verbs the agent should call by name (`gbrain-remember`, …). Omitted verbs stay reachable only through `gbrain-tools_call` (e.g. `search`). Use `deny` globs for admin or dangerous server tools so they disappear from `gbrain-tools_search` and `gbrain-tools_describe` and fail on `gbrain-tools_call`. `factory_reload` after row or `expose` changes; see [`gbrain.md`](gbrain.md). A full server exposes dozens of tools; without `expose`/`deny` the agent only gets the generic `gbrain-tools_*` wrappers but can still reach every tool through `gbrain-tools_call`.

Prefer `{ "credential": "gbrain" }` over `{ "env": "…" }` so Settings → Tools can rotate the bearer without a factory restart. Do not put the bearer in settings or the instance env file.

Put routing prose in the workspace `AGENTS.md` (search gbrain before the open web; which exposed tools to prefer; write scope). The `mcp` prompt section still carries the server's own instructions from the MCP handshake.

## Dial other factories

Copy `fleet` into the factory that should place the calls (the desk), then add a row under `extensionSettings.fleet.targets` in `.swf/settings.json`. The bearer is never in settings.

```bash
npm run integrations -- fleet --to /path/to/factory
```

```json
{
  "extensionSettings": {
    "fleet": {
      "targets": [
        { "id": "lane", "url": "https://lane.example", "credential": "lane" }
      ]
    }
  }
}
```

`url` is the other factory's origin (`http` or `https`, no user or password). `credential` is a name in this factory's credentials file (`SWF_CREDENTIALS_FILE`), stored as `swf:<name>` with the other factory's `SWF_READONLY_KEY` as the key. `config_describe` explains each field.

`fleet_list` asks every target in parallel for `factory_status` on `/ws`. A target that is down, or refuses the bearer, is one row with `error`; the rest still return. `fleet_call` sends `{ "t": "rpc", "method", "params" }` on that socket and returns the result. Use it for the target's own operations (`entries_summary`, `workspace_read`, and the rest). A read-only bearer gets the target's read-only error on a write.

Each call opens its own socket and closes it. A changed row applies on the next call.

**The board.** `fleet_board` polls every target and rewrites `pages/fleet.surface.json`, a rendered page with one status row per factory (green when healthy, amber with problems or recent faults, red when it does not answer) and, for any that needs a look, the sentence to say to Lead. A timer calls it every `pollMinutes` (default 15, `0` turns it off); no model runs. The file changes only when the fleet does, so the page's unread dot means something changed. Add a pill that opens it with `config_set` on `ui`: `nav` = `[{ "label": "Fleet", "page": "pages/fleet.surface.json" }]`.

The board shows state; the daily reading is a cron job you add on the desk with `config_set` (`cron`), for example `{ "cron": "0 8 * * *", "prompt": "Run /fleet-unhobble across every fleet target. Report only what needs a person, citing factory, conversation and entry. Do not file beads or open PRs. Say 'fleet clear' if nothing does." }`.

## Connect Gmail and Drive

```bash
npm run integrations -- gmail drive --to /path/to/factory
```

Both go through the egress router: the factory holds no Google credential at all. `SWF_EGRESS_URL` (the router origin, `http://<host>[:port]`, no path) and `SWF_EGRESS_KEY` name the router and this egressor's key, read from the host environment the same way the other egress-backed settings are (see `deploy/README.md`). The egressor needs grants on the Google upstreams in the router's `state.json` (for example `"google-gmail": { "permissions": ["read", "label", "drafts", "send"], "credential": "google-laneway" }` and `"google-drive"` with `"read", "write", "share"`: each lists permissions and names the credential); each module asks the router once, at boot, which permissions it holds and registers only the tools those permissions need. Granting fewer permissions gives the agent fewer tools, not tools that refuse at call time. If the router cannot be reached or answers an error, both modules register no tools, each logs a `[google]` line with the reason, and the factory boots; restart after fixing the router. `SWF_INFERENCE_API_KEY` only changes where models come from: it never changes which router upstreams work.

`drive` with `write` and `share` lets the agent see, move, rename, trash and share any file the router's Google login owns. Nothing deletes for good (trash keeps 30 days), but a wrong move or a public `drive_share` link is yours to catch. `gmail` with `send` cannot be undone once sent.

**Files.** Attachments and Drive transfers go through workspace files, 5 MB at most, and never through `.swf/` or `.git/`. Over 2 MB, prefer uploading to Drive and sending a link (`drive_share`) to attaching. A csv becomes an xlsx by `drive_upload` with `convert`, then `drive_save` as `xlsx`.

## Limits

No module holds a tool call for a person. Alertmanager asks the agent for a read-only diagnosis; that is an instruction, not a boundary. To keep the agent from changing state, switch bash off (Settings → Harness) or run the factory as a user with nothing but its API keys.
