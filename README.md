# Tiny Software Factory

A persistent agent workspace for recurring work. Shape its pages, tools, prompts, and interface around the work you do.

## What you get

- One agent process with durable conversations and scheduled tasks.
- A web workspace for chat, pages, settings, and shared team conversations.
- Extensions for custom tools, remote MCP servers, Google services, and monitoring.
- Optional model access through provider credentials or a separate [egress-router](https://github.com/svanegmond/egress-router).

The agent builds on [`pi-durable`](https://www.npmjs.com/package/@earendil-works/pi-durable). SWF supplies the web app, workspace, and extensions.

## Requirements

- Node.js `22.19.0` or newer.
- A model provider key, subscription login, or egress-router account.

## Install

```bash
git clone https://github.com/svanegmond/swf.git
cd swf
npm ci
```

## Run

Set a model source in the environment that starts SWF. For a direct provider key, enter it without putting it in shell history:

```bash
read -s -p "Provider key: " SWF_INFERENCE_API_KEY
export SWF_INFERENCE_API_KEY
printf '\n'
SWF_HOST=127.0.0.1 npm start
```

SWF uses OpenRouter by default. Set `SWF_INFERENCE_PROVIDER=opencode` for an OpenCode Go key. You can also run `npm run login` for a supported subscription login.

Open [http://127.0.0.1:4900](http://127.0.0.1:4900).

## Use the egress-router

Run the router as a separate project. In its console, create an egressor and grant access to the upstreams the factory needs. Then set both variables in the SWF process environment:

- `SWF_EGRESS_URL` is the router origin, such as `http://127.0.0.1:8888`.
- `SWF_EGRESS_KEY` is the egressor key shown once by the router.

Set both or neither. SWF loads grants at startup and refreshes them while it runs. A missing or wrong key stops startup. The router answers that case with HTTP 401, 403, or 407. Google integrations use the router. See the [egress-router quick start](https://github.com/svanegmond/egress-router#quick-start).

## Add integrations

Copy an integration into a factory workspace, then configure and enable it in Settings:

```bash
npm run integrations -- mcp --to /path/to/factory
```

See [Integrations](integrations/README.md) for available modules and setup.

## Access and network

Set `SWF_HOST=127.0.0.1` for local use. When unset, SWF listens on all interfaces. Before exposing it to a network, configure `SWF_ALLOWED_HOSTS` and `SWF_KEY`.

The agent's `bash` tool runs with the SWF process user's operating-system permissions. It is not sandboxed. File tools can access the workspace and factory source. Run SWF under an account with access only to files the agent should use. Editing installed source affects every factory that shares that installation.

## Run checks

```bash
npm run verify
```

This typechecks the source, builds the interface, boots the factory, and checks its health endpoint. `npm test` runs the build and boot smoke check.

## License

MIT. See [LICENSE](LICENSE).
