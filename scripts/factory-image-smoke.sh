#!/usr/bin/env bash
# Build the factory image and prove a fresh /data volume answers /api/health.
# Needs a Docker daemon. CI uses scripts/factory-boot-smoke.mjs for the same contract.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
IMAGE="${SWF_IMAGE:-swf:smoke}"
NAME="swf-image-smoke-$$"
PORT="${SWF_SMOKE_PORT:-4901}"

cleanup() {
  docker rm -f "${NAME}" >/dev/null 2>&1 || true
}
trap cleanup EXIT

command -v docker >/dev/null || { echo "docker not on PATH" >&2; exit 1; }
docker info >/dev/null 2>&1 || { echo "docker daemon not reachable" >&2; exit 1; }

echo "==> docker build ${IMAGE}"
docker build -t "${IMAGE}" "${ROOT}"

echo "==> run with empty volume"
docker run -d --name "${NAME}" \
  --read-only \
  --tmpfs /tmp:mode=1777,size=64m \
  -e SWF_INFERENCE_API_KEY="${SWF_INFERENCE_API_KEY:-sk-smoke-not-a-real-key}" \
  -e PORT=4900 \
  -p "127.0.0.1:${PORT}:4900" \
  "${IMAGE}"

echo "==> verify immutable install marker"
docker exec "${NAME}" test -f /opt/swf/.swf-immutable

echo "==> wait for /api/health"
ok=0
for _ in $(seq 1 60); do
  if curl -fsS "http://127.0.0.1:${PORT}/api/health" 2>/dev/null | grep -q '"ok":true'; then
    ok=1
    break
  fi
  sleep 0.5
done
if [[ "${ok}" -ne 1 ]]; then
  echo "health check failed" >&2
  docker logs "${NAME}" >&2 || true
  exit 1
fi
echo "ok: fresh /data boot answered /api/health"
