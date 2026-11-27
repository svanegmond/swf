#!/usr/bin/env bash
# Stage-hook program install, run on the host as the deploy user. Writes only /opt/swf, never /var/lib/swf or /etc/swf.
set -euo pipefail

if [[ -z "${CI:-}${GITHUB_ACTIONS:-}${FORGEJO_ACTIONS:-}" ]]; then
  echo "error: deploy is CI-only; push to main to ship." >&2
  exit 1
fi

APP_DIR="${APP_DIR:-/opt/swf}"
SOURCE_DIR="${SOURCE_DIR:?set SOURCE_DIR to the staged checkout}"
DEPLOY_USER="${DEPLOY_USER:-$(id -un)}"
PRIV="${PRIV:-/usr/local/sbin/gitnorth-swf-priv}"
SWF_INSTANCE="${SWF_INSTANCE:?set SWF_INSTANCE}"
PROBE_URL="${PROBE_URL:?set PROBE_URL}"
PROBE_HOST="${PROBE_HOST:-}"

log() { printf '==> %s\n' "$*"; }

if [[ ! -x "${PRIV}" ]]; then
  log "error: missing privilege helper ${PRIV}"
  exit 1
fi

if [[ ! -f "${SOURCE_DIR}/REVISION" ]]; then
  log "error: missing source REVISION"
  exit 1
fi
revision=$(<"${SOURCE_DIR}/REVISION")
if [[ ! "${revision}" =~ ^[0-9a-f]{40}$ ]]; then
  log "error: missing or invalid source REVISION"
  exit 1
fi

stage_name="svanegmond-swf-${revision}"
if [[ "$(basename "${SOURCE_DIR}")" != "${stage_name}" ]]; then
  log "error: stage directory must be ${stage_name}, got $(basename "${SOURCE_DIR}")"
  exit 1
fi

# Two pushes' legs can overlap; one install into APP_DIR at a time.
exec 9>"$(dirname "${SOURCE_DIR}")/.swf-install.lock"
flock 9

log "Deploying ${revision} from ${SOURCE_DIR} → ${APP_DIR} (as ${DEPLOY_USER})"

# Bootstrap left a checkout here; releases are file copies, not Git checkouts.
rm -rf -- "${SOURCE_DIR}/.git"

log "npm ci + client build (stage)"
cd "${SOURCE_DIR}"
npm ci --no-audit --no-fund
npm run build

# Reloads validate instance modules but never rebuild the program tree between releases.
touch "${SOURCE_DIR}/.swf-immutable"

log "Promote stage via constrained helper"
sudo "${PRIV}" program-install "${revision}"

log "Converge declared swf@${SWF_INSTANCE} (factory + exporter units)"
sudo "${PRIV}" instance-ensure "${SWF_INSTANCE}"

log "Probe ${PROBE_URL} for revision ${revision}"
probe=(curl -fsS --max-time 5)
[[ -z "${PROBE_HOST}" ]] || probe+=(-H "Host: ${PROBE_HOST}")
ok=0
for _ in 1 2 3 4 5 6 7 8 9 10; do
  body=$("${probe[@]}" "${PROBE_URL}" 2>/dev/null || true)
  if [[ "${body}" == *'"ok":true'* && "${body}" == *"\"revision\":\"${revision}\""* ]]; then
    ok=1
    break
  fi
  sleep 2
done
if [[ "${ok}" -ne 1 ]]; then
  log "error: health check failed for ${PROBE_URL} (need ok:true and revision:${revision})"
  exit 1
fi

log "Deploy OK (${revision})"