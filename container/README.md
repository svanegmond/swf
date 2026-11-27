# Side container

Optional Docker workspace for **development** mount checks and in-container browser opens. Chromium lives in this image, not in the factory package. Memory is capped at 1.5 GiB.

The factory product image is the repo-root `Dockerfile`, not this file.

## How it starts

When **Browser** is on, the factory starts the container itself on the first tool call (`docker compose up -d --build`). You do not run Compose as `swf` (or at all) for normal use.

For a local laptop checkout without a running factory, you can still bring it up by hand from the repo root:

```bash
SWF_ROOT="$PWD" docker compose -f container/compose.yaml up -d
```

Use an absolute `SWF_ROOT`.

## Tools

```bash
npm run integrations -- browser-use
```

Restart and switch **Browser** on. Pages on the host are reachable as `host.docker.internal`.

## Stop

As yourself (docker group), from a machine that can talk to the daemon:

```bash
docker compose -f /opt/swf/container/compose.yaml -p swf-dev down
```

Or locally: `docker compose -f container/compose.yaml down`. Leave it down between sessions on small hosts.

## Notes

The container root is read-only. Only `/workspace`, `/tmp`, and `/dev/shm` are writable.

Production loads these tools only when the instance allowlist names `browser-use`.
