# Recipes: ingress, push, remote MCP

"Reload" means the loop in `self-edit.md`. Test doubles: `fauxApp` (`test/support/faux.ts`) and `TestClient` (`test/support/wsclient.ts`).

- **RW-1** `TestClient` connects to `/ws` like a browser. It offers `rpc(method, params)`, collects every push in `pushes`, and exposes the root transcript as `rootItems`.
- **RW-2** Every repository path and code name in backticks in this file exists in the tree.
- **RW-3** A `/x/` route matches its method and exact path. Host, Origin and key checks run before the handler, and a body over 1 MB is refused.
- **RW-4** `bridge.push` is called only in `server/app.ts`, so a module cannot push.
- **RW-5** A browser method is an operation row, so its recipe is the agent tool one in `recipes/server.md`. The bridge in `server/ws.ts` hands every `{ t: "rpc" }` frame to `Operations.callFromBrowser`. Built-in rows join the table before modules load, so a module row with a built-in name is refused and that module is reported and skipped.

## /x/ ingress that submits to the root
- Want: an outside HTTP call starts or queues a run.
- Read first: `integrations/alertmanager.mjs`; `server/host.ts`.
- Edit: `harness_engineering/<name>.mjs`: `host.route("POST", "/x/<name>", async (req) => { await host.root.submit({ type: "input", content, requestId, whenBusy: "followUp" }, host.context); return { body } })`. `req` has `query`, `headers`, `body` (a Buffer) and `json()`. One `requestId` per event turns a redelivery into the same run. Add `entry: { kind, data }` to record a custom entry, which renders only with a client card. `{ type: "write", entry, requestId }` records with no run.
- Prove: a test like the alertmanager case in `test/integrations.test.ts`; reload; `curl -X POST localhost:<port>/x/<name> -d …`; see the turn.
- Do not: register outside `/x/` (it throws); expect prefix matching or bodies over 1 MB; add routes to `server/http.ts` (`AGENTS.md` Implementation constraints). With `SWF_KEY` set, a request without the key gets 401.
- Tier: 1.
- For: mint, mount, downstream.
- Exemplar: `integrations/alertmanager.mjs`.

## WS push topic
- Want: the server tells every open browser something new.
- Read first: the `bridge.push` calls in `server/app.ts`; the `push` case in `client/src/store.ts`; `client/src/views/agent-surface/model.ts`; commit 777fda4.
- Edit: `shared/protocol.ts`: a topic constant, a payload type and a parser. `server/app.ts`: give the extension a closure over `bridge.push(TOPIC, data)`, as `pushSurface` reaches `ControlDeps`. Client: a hook that reads `useTopic(TOPIC)` and parses it; the store keeps the last payload of every topic except `pages` and `error`. Pushes reach open sockets only and are never replayed, so give first load an operation, as Pulse calls `tasks_list` beside the `tasks` topic (`client/src/views/pulse/model.ts`). Test with `TestClient.pushes`, as in `test/agent-surface.test.ts`.
- Prove: `npm test`; reload; a `TestClient` script sees the push.
- Do not: reuse `pages`, `error`, `focus`, `tasks`, `team`, `agent-surface`, `branches` or `config:<domain>`; branch on the topic in `client/src/store.ts`; push state the agent cannot also read (`VISION.md` Boundaries).
- Tier: 2.
- For: mint, maintainer.
- Exemplar: commit 777fda4 (`focus` and `agent-surface`).

## Remote MCP server
- Want: tools from a remote MCP server, `<name>-tools_search`, `<name>-tools_describe` and `<name>-tools_call`, with the server's own `instructions` in the `mcp` prompt section.
- Read first: `integrations/mcp.mjs`; `mcpSettingsSchema` in `server/remote-mcp.ts`. GBrain (two-plane secrets, Laneway checklists): `integrations/gbrain.md`.
- Edit: once per factory, `npm run integrations -- mcp` when `harness_engineering/` has no copy of `mcp.mjs`. Then `config_set` settings `extensionSettings.mcp.servers` to `[{ name, url, headers: { Authorization: { credential: "<name>" } } }]` and reload, because the module reads its rows at load. Optional per row: `expose` (server tool names registered as native `<name>-<tool>` tools with the server's schema; listed at load, and a missing name fails the load; `<name>-<tool>` is at most 64 characters) and `deny` (globs hidden from `<name>-tools_search` and refused by `<name>-tools_call`). An exposed name may not be `tools_search`, `tools_describe` or `tools_call`. The human pastes the whole header value (`Bearer …`) on the row's Connect in Settings, Tools: `mcp_connect` checks it with initialize and `tools/list`, stores it in the credentials file, and reconnects without a restart. A header may read `{ env: "<ENV_NAME>" }` from the factory's environment instead; that value changes only with a supervisor restart.
- Prove: `test/remote-mcp.test.ts`; live, call `<name>-tools_search`, and read the `mcp` layer in Settings, Prompt.
- Do not: put a secret in the URL or in settings (both are rejected); have the agent pass a header value (`mcp_connect` refuses it); add a stdio transport or a second config file.
- Tier: 1 for the copy; then 0 per server, plus a reload.
- For: mint, mount, downstream.
- Exemplar: commit 73ef688.
