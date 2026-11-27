#!/usr/bin/env bash
# One deploy leg: act on plan.ts's decision for one installation and post commit status deploy/<id>.
# Posts the status, then exits 0 on success or skip and 1 on error/failure so the matrix job goes red.
# Only a status that cannot be posted fails the job before that post runs.
set -euo pipefail

SOURCE_DIR="${SOURCE_DIR:-${GITHUB_WORKSPACE:-$PWD}}"
sha="${LEG_SHA:?}"
short="${sha:0:7}"

post() {
  local state=$1 description=$2
  local server="${GITHUB_SERVER_URL:?}" repo="${GITHUB_REPOSITORY:?}"
  printf '==> deploy/%s: %s (%s)\n' "${LEG_ID}" "${state}" "${description}"
  local body
  body=$(STATE="${state}" DESCRIPTION="${description}" RUN_URL="${server%/}/${repo}/actions/runs/${GITHUB_RUN_NUMBER:-}" \
    python3 -c 'import json, os; print(json.dumps({"state": os.environ["STATE"], "context": "deploy/" + os.environ["LEG_ID"], "description": os.environ["DESCRIPTION"][:140], "target_url": os.environ["RUN_URL"]}))')
  curl -fsS -o /dev/null -X POST \
    -H "Authorization: token ${STATUS_TOKEN:?}" -H "Content-Type: application/json" \
    -d "${body}" "${server%/}/api/v1/repos/${repo}/statuses/${sha}" \
    || { echo "cannot post status deploy/${LEG_ID}" >&2; exit 1; }
}

leg_fail() {
  post "$@"
  exit 1
}

case "${LEG_DECISION}" in
  skip) printf '==> deploy/%s: skipped (%s)\n' "${LEG_ID}" "${LEG_REASON}"; exit 0 ;;
  error) leg_fail error "${LEG_REASON}" ;;
  deploy) ;;
  *) leg_fail error "unknown plan decision ${LEG_DECISION}" ;;
esac

head=$(git -C "${SOURCE_DIR}" rev-parse --verify HEAD)
[[ "${head}" == "${sha}" ]] || leg_fail error "checkout is ${head:0:7}, not ${short}"

key_b64="${!LEG_SECRET:-}"
[[ -n "${key_b64}" ]] || leg_fail error "secret ${LEG_SECRET} is not set"
install -m 700 -d "${HOME}/.ssh"
key="${HOME}/.ssh/deploy_${LEG_ID}"
trap 'rm -f "${key}"' EXIT
printf '%s' "${key_b64}" | base64 -d >"${key}" 2>/dev/null || leg_fail error "secret ${LEG_SECRET} is not base64"
chmod 600 "${key}"
unset key_b64

host="${LEG_TARGET#*@}"
if ! timeout 10 bash -c "</dev/tcp/${host}/22" 2>/dev/null; then
  leg_fail error "${host}:22 unreachable from this runner"
fi

ssh_opts=(-i "${key}" -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new -o ConnectTimeout=15)
remote() { ssh "${ssh_opts[@]}" "${LEG_TARGET}" "$@"; }

# ssh exits 255 when it cannot connect or authenticate: the install never started, so that is `error`.
outcome() {
  local code=$1 what=$2
  if [[ "${code}" -eq 255 ]]; then
    leg_fail error "ssh to ${LEG_TARGET} failed during ${what}"
  fi
  leg_fail failure "${what} failed (exit ${code})"
}

case "${LEG_KIND}" in
  stage)
    stage="${REMOTE_STAGE:-/var/tmp/gitnorth-deploy/${GITHUB_REPOSITORY//\//-}-${sha}}"
    code=0
    remote "rm -rf '${stage}' && mkdir -p '${stage}'" || code=$?
    [[ "${code}" -eq 0 ]] || outcome "${code}" "staging"
    RSYNC_RSH="ssh ${ssh_opts[*]}" rsync -az --delete --exclude-from="${SOURCE_DIR}/deploy/rsync-excludes.txt" \
      "${SOURCE_DIR}/" "${LEG_TARGET}:${stage}/" || outcome "$?" "rsync"
    remote "printf '%s\\n' '${sha}' > '${stage}/REVISION' && cd '${stage}' && \
      CI=true SOURCE_DIR='${stage}' SWF_INSTANCE='${LEG_INSTANCE}' PROBE_URL='${LEG_PROBE_URL}' PROBE_HOST='${LEG_PROBE_HOST}' \
      bash deploy/install-program.sh" || outcome "$?" "install"
    post success "deployed ${short} to swf@${LEG_INSTANCE}"
    ;;
  forced)
    out=$(remote "deploy ${sha}") || { code=$?; printf '%s\n' "${out:-}"; outcome "${code}" "install"; }
    printf '%s\n' "${out}"
    summary=$(grep '^swf-ci-deploy: result=' <<<"${out}" | tail -n1 || true)
    case "${summary}" in
      *result=installed*) done="deployed ${short}" ;;
      *result=unchanged*) done="${short} already installed" ;;
      *result=superseded*) done="newer revision already installed" ;;
      *) leg_fail failure "install printed no result line" ;;
    esac
    if [[ "${summary}" != *" unit=active"* ]]; then
      post success "${done}; swf@${LEG_INSTANCE} not running, left stopped"
      exit 0
    fi
    port="${LEG_PROBE_URL#http://127.0.0.1:}"
    port="${port%%/*}"
        remote "probe ${port} ${sha}" || outcome "$?" "health probe"
    post success "${done}; swf@${LEG_INSTANCE} healthy"
    ;;
  *) leg_fail error "unknown hook kind ${LEG_KIND}" ;;
esac
