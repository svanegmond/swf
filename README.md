# Tiny Software Factory (swf)

Durable TypeScript agent factory: one long-lived agent process, Vite/React workspace UI, WebSocket RPC, pi-durable harness, extension registry, scheduled tasks, and optional self-edit of its own source.

Companion credential boundary: [egress-router](https://github.com/svanegmond/egress-router).

**Keywords:** durable agents, pi-durable, pi-ai, agent harness, TypeScript, Node.js, Vite, React, WebSocket RPC, tool registry, extension system, task graph, compaction, cron, OAuth, OpenRouter, Anthropic, OpenAI Codex, OpenCode Go, Google APIs, Prometheus, Forgejo, self-modifying agent, MCP

![Agent working: OpenCode Go turn with tool calls while the page updates](docs/images/working.jpg)

![After the run: pages edited and created beside the transcript](docs/images/pages-and-agent.jpg)

![Settings: model, presets, and subagent routing](docs/images/settings.jpg)

## Stack

| Layer | Tech |
| --- | --- |
| Runtime | Node.js 22+, TypeScript |
| Agent | `@earendil-works/pi-durable`, `pi-ai`, `pi-mcp`, `pi-schema` |
| UI | React 18, Vite 6, xterm, dnd-kit |
| Transport | WebSocket RPC + thin HTTP (`/api/health`, `/metrics`) |
| Models | OpenRouter catalog, egress grants, or direct `SWF_INFERENCE_API_KEY` |
| Ops | Docker image, Prometheus text metrics, optional remote MCP integrations |

## Requirements

- Node.js `>=22.19.0`
- At least one model source (see below)

## Install

```bash
git clone https://github.com/svanegmond/swf.git
cd swf
npm install
```

## Run

```bash
export SWF_INFERENCE_API_KEY=sk-or-...   # OpenRouter by default
# optional: SWF_INFERENCE_PROVIDER=opencode  # OpenCode Go key instead
npm start
```

Open [http://localhost:4900](http://localhost:4900).

```bash
npm run verify   # typecheck, build, unit tests, one boot smoke
```

### Model sources

Use one (or combine):

1. **Direct provider key:** `SWF_INFERENCE_API_KEY` (+ optional `SWF_INFERENCE_PROVIDER`: `openrouter` default, or `opencode`)
2. **Egress router:** `SWF_EGRESS_URL` + `SWF_EGRESS_KEY` (both or neither). See [egress-router](https://github.com/svanegmond/egress-router). Google integrations expect the router.
3. **Subscription login:** `npm run login` (Codex / Anthropic via Pi) or `npm run login -- cursor`

Unprefixed `OPENROUTER_API_KEY` / `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` are ignored.

### Connect to an egress router

1. Create an egressor in the router console; copy the key once
2. Set `SWF_EGRESS_URL` (origin only, e.g. `http://127.0.0.1:8888`) and `SWF_EGRESS_KEY`
3. Grant upstreams to that egressor; restart the factory (boot loads `GET /routes`; grants refresh about once a minute)

### More factories

```bash
# Mount: code here, workspace elsewhere
npm run init -- ~/src/my-app
SWF_ROOT=~/src/my-app PORT=4901 npm start

# Fork a full copy
npm run mint -- /tmp/demo-factory --port 4950
```

File tools stay inside the workspace. The project shell is not a sandbox.

## Architecture (short)

- **Harness:** pi-durable conversation, tasks, tools, hooks; swf is a thin HTTP/WS/UI shell
- **Extensions:** `defineExtension` under `server/extensions/` and `harness_engineering/`
- **Shared schemas:** RPC and controls share one registration surface (`shared/`)
- **Focus views / pages:** working material outside the chat transcript
- **Egress client:** `server/models.ts` mounts providers from router grants (`ROUTE_TOKENS`)
- **In-tree router source:** `egress/` (same code published standalone as egress-router)

## Hosting notes

- `SWF_HOST`, `SWF_ALLOWED_HOSTS`, optional `SWF_KEY` for network exposure
- Instance env commonly lives in `/etc/swf/<instance>.env` (root, mode 0600)
- Project shells inherit a fixed allowlist plus optional `SWF_PROJECT_ENV_ALLOW`
- Metrics: `/metrics`; optional SQLite exporter when the process is down
- Integrations templates: `integrations/`

## Self-edit recovery

```bash
npm run doctor   # reset to last known-good commit and rebuild
```

Restart `npm start` afterwards.

## Version

`1.5.0` — MIT. Development continues on a private forge; this tree is a public release snapshot.
