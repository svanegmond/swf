# Data paths between server and browser

- **DP-1** One WebSocket at `/ws` carries JSON text frames. The envelopes are `ClientMessage` and `ServerMessage` in `shared/protocol.ts`. The test double for every row below is `TestClient` (`test/support/wsclient.ts`) on `fauxApp` (`test/support/faux.ts`).

| Path | Server publish site | Type in `shared/protocol.ts` | Client consume site |
|---|---|---|---|
| RPC | operation rows (`tools-rpc.md`) in the one `Operations` table built in `server/app.ts`; `server/ws.ts` hands each frame to `Operations.callFromBrowser` | `{ t: "rpc" }`; params checked against the row's `args`, results untyped, except the branch operations typed in `shared/branches.ts` | `store.rpc()` in `client/src/store.ts` |
| Push topics | `bridge.push` in `server/app.ts`: `pages`, `config:<domain>`, `tasks`, `team`, `agent-surface`, `focus`; `error` from `server/ws.ts` | `{ t: "push", topic, data: unknown }` | the `push` case in `client/src/store.ts`; `useTopic` |
| Transcript ops | the watch in `server/ws.ts`: the whole view, then patches | `{ t: "ops" }` with `WireOp` | the `ops` case in `client/src/store.ts`; `useConv`; older entries through `entries_list` |
| Focus | the `pushFocus` closure in `server/app.ts`, called only by `surface_push` | `FocusPushSelection`, `parseFocusPush` | `store.select`; `client/src/focus/resolve-focus.tsx` |
| Config | `f.store.on("change")` in `server/app.ts` pushes `{ document }` or `{ problem }` | domains in `shared/domains.ts`; shapes are the schemas in `server/config.ts` | `refreshConfig` on connect; `useConfig(domain)` |
| Surface | the `pushSurface` closure, from `server/extensions/agent-surface.ts`; or a saved `pages/**/*.surface.json` | `AgentSurfacePush`, `parseAgentSurfacePush` | `client/src/views/agent-surface/model.ts`; `client/src/focus/WorkspaceFileFocus.tsx` |

- **DP-2** The store keeps the last payload of each topic. Two topics are special: `pages` makes it re-list the workspace, and `error` joins the error list. Three more are kept and also act: `config:settings` reloads the team index, `team` watches every room's conversation, and the `branches` tree watches every root and every branch under it, so each Conversations row has its newest entries.
- **DP-3** A push goes to the sockets open at that moment and is never replayed. A tab opened later has no live surface and no focus push.
- **DP-4** RPC dispatch looks the method up in the operation table. An unknown method answers `unknown method <name>`, bad arguments answer `<name> needs <field>` or `<name>: <field>: <problem>`, and a throwing handler answers its message.
- **DP-5** Every path and code name in backticks in this file exists in the tree.

## Shared chat image policy

- **DP-15** `shared/chat-attachments.ts` defines the 1.5 MB chat image limit, attachment path format, and PNG, JPEG, GIF, and WebP MIME mapping. `client/src/attachments.ts` and `server/chat-submit.ts` use that shared limit and path validation. Image signature sniffing remains client-side.

## What an extension cannot do today

- **DP-9** Push to the browser: `HostApi` has no push method.
- **DP-10** Add a view or a transcript card without a client rebuild: a Focus view is a `*_VIEW` constant listed in the array that builds `client/src/focus/view-registry.ts`'s `VIEWS` map, and `registerEntryKind` runs only in client code; the client has no dynamic `import(`.
- **DP-11** Receive audio or binary input: frames are JSON text, a model input part is text or an image, and chat attachments are images up to 1.5 MB. A `/x/` route takes a body up to 1 MB.
- **DP-12** Notify a human with no open tab: the client has no Notification API or service worker, only the tab badge in `client/src/tab-badge.ts`.
- **DP-13** Make a surface interactive: every block kind is display only, and `surface_push` replaces the whole document.

## Reaching the browser's side from bash

Every browser method is also an agent tool (`tools-rpc.md`), so the agent needs no socket to call one. To read `pushes`, with no `SWF_KEY` set, a `node` script run from `bash` can import `TestClient` and connect to `ws://127.0.0.1:<port>/ws`. The port is in `.swf/instance.json`, default 4900. `curl` reaches `/`, `/x/*` and `/metrics`. With a key set, the agent's shell does not have it and only `/api/health` answers.

## What the agent cannot see about the browser

- **DP-6** Whether a tab loaded the new bundle, the rendered page, and console errors. No browser automation is a dependency; `test/support/browser.ts` needs `playwright-core` installed by hand.
- **DP-7** The open view or file, the page unread dots and each conversation's last entry seen (the dots on `‹ Lead` and the Conversations rows) live in the tab's memory and `localStorage`. The tab's active conversation lives in `sessionStorage`, so a reload returns to it. No RPC or tool reports them.
- **DP-8** Whether a push arrived. The `swf_ws_clients` gauge on `/metrics` only counts open sockets.
- A real look needs the human.
