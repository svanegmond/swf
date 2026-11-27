# GBrain from a SWF factory

Cold-start map for agents and operators. Authority for **factory** wiring lives here and in [`integrations/README.md`](README.md) § GBrain; implementation is [`mcp.mjs`](mcp.mjs). Host install playbooks live outside this repo—infrastructure docs on the deployment host are not the source of truth for MCP row shape or credential storage.

## Two planes (do not conflate)

```mermaid
flowchart TB
  subgraph factory["SWF factory (swf@instance)"]
    settings[".swf/settings.json\nmcp.servers[]"]
    cred["SWF_CREDENTIALS_FILE\nswf:gbrain bearer"]
    mcp["harness_engineering/mcp.mjs"]
    agent["Agent tools:\ngbrain-* / gbrain-tools_*"]
    settings --> mcp
    cred --> mcp
    mcp --> agent
  end
  subgraph brain["GBrain process (gbrain serve)"]
    deployenv["$GBRAIN_HOME/deploy/env\nembeddings + dream LLM keys"]
    cfg["gbrain config\nmodels.dream.*, tiers"]
    mcpHTTP["HTTP MCP /mcp"]
    dream["dream / synthesize / embeddings"]
    deployenv --> dream
    cfg --> dream
    dream --> mcpHTTP
  end
  mcp -->|"Authorization bearer"| mcpHTTP
```

| Question | Answer |
| --- | --- |
| Where does the agent get memory tools? | Factory: `mcp` row + `mcp.mjs` (`expose` / `deny` / wrappers). |
| Where does dream/synthesis get LLM keys? | Brain: `$GBRAIN_HOME/deploy/env` + `gbrain config set`, **not** SWF env or MCP settings. |
| Where is the MCP client token? | Factory: `swf:gbrain` via Settings → Tools → Connect (preferred), or legacy `{ "env": "…" }` on the row. |
| Who mints the MCP bearer? | On the brain host: `gbrain auth create <client> --scopes read,write`. |

## Factory checklist

1. **Module** — `npm run integrations -- mcp --to "$SWF_ROOT"` (or ensure `harness_engineering/mcp.mjs` exists). Enable **Remote MCP** under Settings → Harness.
2. **Row** — Append one object to `extensionSettings.mcp.servers` in `.swf/settings.json` (full wrapper in [`README.md`](README.md)):

```json
{
  "name": "gbrain",
  "url": "http://127.0.0.1:65020/mcp",
  "headers": { "Authorization": { "credential": "gbrain" } },
  "expose": ["remember", "get_page"],
  "deny": ["reveal_*"]
}
```

3. **`factory_reload`** — The module reads `servers` at load. Reload after copying `mcp.mjs`, after adding or editing the row (`expose` / `deny` / url), and again when `mcp_connect` says exposed native tools need a reload. Until the row is loaded, `mcp_connect` answers `no MCP row named gbrain was loaded`.

- **`expose`**: server tool names become first-class `gbrain-<tool>` tools (schemas at load). Omit tools you only want via `gbrain-tools_call` (e.g. `search`).
- **`deny`**: globs hidden from `gbrain-tools_search` and `gbrain-tools_describe`, and refused on `gbrain-tools_call`.
- Without `expose`/`deny`, the agent still has `gbrain-tools_search|describe|call` and can reach **all** server tools through `gbrain-tools_call` (~100+ on a full brain).

4. **Bearer** — Settings → Tools → gbrain → paste `Bearer <token>` → Connect. Stored as `swf:gbrain` in `SWF_CREDENTIALS_FILE`. Bearer rotation via Connect does **not** need a factory reload. Do **not** put the bearer in settings JSON, instance env (`/etc/swf/*.env`), or `GBRAIN_MCP_*` env vars unless you deliberately choose the env header form (requires restart to rotate).

5. **Workspace routing** — `AGENTS.md` at `settings.cwd`: search gbrain before the open web; prefer exposed tools; state write source (e.g. `laneway-truth`). Empty `AGENTS.md` means no operator routing layer—the `mcp` prompt section still gets server instructions from the handshake.

## Brain checklist (same host as Laneway typical)

1. **`deploy/env`** — Path: `/var/lib/gbrain-laneway/deploy/env` when `GBRAIN_HOME` is that tree. **Operator-maintained on host** (install automation may create an empty stub only; never commit values). Mode 0600, brain service user.
   - Embeddings: e.g. `OPENROUTER_API_KEY=…`
   - Dream/synthesis (optional): provider keys here (e.g. OpenCode router), **not** scratch paths like `/tmp/oc` and **not** the factory’s `/etc/swf/laneway.env`.
   - After edits: restart `gbrain-serve` (user unit for `gbrain-laneway`), not `swf@laneway`.

2. **Dream models** — `gbrain config set models.dream.synthesize …` (and related keys). Confirm with `gbrain models` and `gbrain doctor` (e.g. `cycle_freshness`, `dream_paid_loop`).

3. **MCP auth** — `gbrain auth list` shows active clients; revoke stale tokens when rotating.

4. **Health** — `curl -sS http://127.0.0.1:65020/health`; MCP initialize with the same `Authorization` value the factory stores.

## Verify (factory)

From a machine that can reach the factory WebSocket (with `SWF_KEY`):

- RPC `mcp_connect` `{ "server": "gbrain" }` → `gbrain: connected, N tools, …`
- `harness_list` → `mcp` extension loaded, no `mcp.mjs` error
- Agent: `gbrain-tools_search` (denied tools absent), `gbrain-remember` or `gbrain-tools_call` for `search`

## Laneway reference state (2026-11)

Use to see what is **done on host** vs **still owed**; re-probe before acting.

| Item | Expected when complete | Notes |
| --- | --- | --- |
| `swf:gbrain` in auth | Present | Migrated off `GBRAIN_MCP_KEY` in `/etc/swf/laneway.env`. |
| MCP row credential | `{ "credential": "gbrain" }` | Not `{ "env": "GBRAIN_MCP_KEY" }`. |
| `expose` / `deny` | Non-empty policy | Live row has often been bare → full surface via `_call`. |
| `AGENTS.md` | Routing block | `laneway/gbrain-routing` content may exist off-host; workspace file may be empty. |
| Brain `deploy/env` | OpenRouter + optional OpenCode | Not wired through SWF; doctor may warn on dream/cycle until set. |

Product beads **swf-kv0q.4** (factory row + AGENTS) and **swf-kv0q.5** (deploy/e2e) tracked the remaining factory/ops cutover when this doc was written.

## Common mistakes

| Symptom | Likely cause |
| --- | --- |
| “Creds don’t work” but MCP curl OK | Looking at `auth.json` for OAuth only; bearer is `swf:gbrain`, or env row vs Connect UI mismatch. |
| `invalid_token` in manual curl | Double `Bearer` (`Authorization: Bearer Bearer …`) or wrong header shape. |
| Agent sees 132 tools | No `expose`/`deny`; wrappers still allow `_call` to everything. |
| Dream still on wrong provider | Keys/model on brain `deploy/env` + `gbrain config`, not factory. |
| OpenCode in `/tmp/oc` | Not read by `gbrain-serve`; copy into `deploy/env` under the env name gbrain expects, restart serve. |

## SWF code touchpoints

| File | Role |
| --- | --- |
| [`integrations/mcp.mjs`](mcp.mjs) | Tools, `mcp_connect`, expose/deny at load, `mcp` prompt section |
| [`server/remote-mcp.ts`](../server/remote-mcp.ts) | Header resolution, `parseMcpServers`, streamable HTTP client |
| [`docs/repo-orient/recipes/wire.md`](../docs/repo-orient/recipes/wire.md) | Recipe RW: remote MCP row |