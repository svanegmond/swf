# Browser container

The optional `browser-use` integration runs Chromium in a separate container. The browser container cannot write to the host workspace, and Chromium does not run inside the factory process.

## Enable browser use

From the factory repository, copy the integration into a workspace:

```bash
npm run integrations -- browser-use --to /path/to/factory
```

Install Docker Compose v2. The integration uses `container/compose.yaml` by default. Set `SWF_ROOT` to the workspace path, then start the container:

```bash
SWF_ROOT="$PWD" docker compose -f container/compose.yaml up -d --build
```

The factory starts the service on the first `browser_open` call when it is not running. The container mounts the workspace at `/workspace` and keeps its root filesystem read-only. Chromium can reach host services at `host.docker.internal`.

Set `SWF_CONTAINER_COMPOSE` to use another Compose file. Set `SWF_CONTAINER_PROJECT` to choose a Compose project name.

## Stop the container

```bash
SWF_ROOT="$PWD" docker compose -f container/compose.yaml down
```
