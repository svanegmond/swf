# Deploy notes

This tree includes host install helpers used in production. Paths below are the conventional layout; adjust for your host.

| Path | Role |
| --- | --- |
| `/opt/swf` | Program tree |
| `/var/lib/swf/<instance>` | Per-instance data (`SWF_ROOT`) |
| `/etc/swf/<instance>.env` | Service environment (root, mode 0600) |

## Model credentials

Provider sources come from the service environment, never from interactive project shells.

- Direct key: `SWF_INFERENCE_API_KEY` and optional `SWF_INFERENCE_PROVIDER` (`openrouter` or `opencode`)
- Egress router: `SWF_EGRESS_URL` + `SWF_EGRESS_KEY` (both or neither). Source: [egress-router](https://github.com/svanegmond/egress-router)
- Optional subscription login via `npm run login` into Pi `auth.json` (`SWF_CREDENTIALS_FILE`)

Project shells see only the allowlist in `shared/shell-env.ts` plus names listed in `SWF_PROJECT_ENV_ALLOW`.

## Egress router on the host

Run the router as its own process or container. Point factories at its origin. Keep `state.json` mode 0600 on the router uid. Set `EGRESS_PUBLIC_ORIGIN` when using Google OAuth in the console.

Design constraints for the router live in `egress/AGENTS.md`.

## Image

`Dockerfile` builds the factory image. The router image is `egress/Dockerfile` (also published from the egress-router repo).
