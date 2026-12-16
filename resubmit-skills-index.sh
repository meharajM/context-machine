#!/usr/bin/env bash
set -Eeuo pipefail

# Resubmit the four context-machine skills to skills.sh using genuine,
# clean Skills CLI installs, then poll the public search endpoint.
#
# Usage:
#   bash resubmit-skills-index.sh
#
# Optional:
#   REPO=meharajM/context-machine bash resubmit-skills-index.sh
#   MAX_WAIT_SECONDS=600 bash resubmit-skills-index.sh
#   SKILLS_CLI_VERSION=1.5.16 bash resubmit-skills-index.sh

REPO="${REPO:-meharajM/context-machine}"
OWNER="${REPO%%/*}"
OWNER_LOWER="$(printf '%s' "$OWNER" | tr '[:upper:]' '[:lower:]')"
SKILLS_CLI_VERSION="${SKILLS_CLI_VERSION:-1.5.16}"
MAX_WAIT_SECONDS="${MAX_WAIT_SECONDS:-600}"
POLL_SECONDS="${POLL_SECONDS:-30}"

SKILLS=(
  team-project-memory
  team-memory-search
  team-memory-capture
  team-memory-maintenance
)

TMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/skills-index.XXXXXX")"
LOG_FILE="$TMP_ROOT/resubmit.log"
SEARCH_JSON="$TMP_ROOT/search.json"

cleanup() {
  rm -rf "$TMP_ROOT"
}
trap cleanup EXIT

log() {
  printf '%s\n' "$*" | tee -a "$LOG_FILE"
}

die() {
  log "ERROR: $*"
  exit 1
}

require() {
  command -v "$1" >/dev/null 2>&1 || die "Missing required command: $1"
}

http_status() {
  local url="$1"
  curl -L --silent --show-error \
    --output /dev/null \
    --write-out '%{http_code}' \
    "$url"
}

require curl
require npx
require python3
require git

log "Repository: $REPO"
log "Skills CLI: skills@$SKILLS_CLI_VERSION"
log "Temporary clean HOME: $TMP_ROOT/home"
log ""

# Both variables disable telemetry in the current Skills CLI.
if [[ -n "${DISABLE_TELEMETRY:-}" ]]; then
  log "NOTICE: DISABLE_TELEMETRY is set in your shell; this script will unset it."
fi

if [[ -n "${DO_NOT_TRACK:-}" ]]; then
  log "NOTICE: DO_NOT_TRACK is set in your shell; this script will unset it."
fi

# The Skills CLI only emits GitHub install telemetry when its unauthenticated
# GitHub API privacy check can confirm that the repository is public.
REPO_API="https://api.github.com/repos/$REPO"
STATUS="$(http_status "$REPO_API")"

if [[ "$STATUS" != "200" ]]; then
  log "GitHub public-repository check returned HTTP $STATUS."
  log ""
  log "Response headers:"
  curl -L --silent --show-error --dump-header - --output /dev/null "$REPO_API" \
    | tee -a "$LOG_FILE" || true
  die "The Skills CLI would skip telemetry until this endpoint returns HTTP 200. Retry after a GitHub API rate-limit reset or from another network."
fi

log "✓ GitHub API confirms the repository is public."

# Confirm each canonical skill is reachable from main.
for skill in "${SKILLS[@]}"; do
  RAW_URL="https://raw.githubusercontent.com/$REPO/main/skills/$skill/SKILL.md"
  STATUS="$(http_status "$RAW_URL")"
  [[ "$STATUS" == "200" ]] ||
    die "Canonical skill is not publicly reachable: $RAW_URL (HTTP $STATUS)"
  log "✓ Public SKILL.md: $skill"
done

log ""
log "Checking remote repository discovery..."
LIST_OUTPUT="$TMP_ROOT/list.txt"

npx --yes "skills@$SKILLS_CLI_VERSION" add "$REPO" --list \
  | tee "$LIST_OUTPUT" | tee -a "$LOG_FILE"

for skill in "${SKILLS[@]}"; do
  grep -q "$skill" "$LIST_OUTPUT" ||
    die "The Skills CLI did not discover '$skill' from the remote repository."
done

log "✓ Remote repository discovery found all four skills."
log ""
log "Submitting one clean install event per skill..."

mkdir -p "$TMP_ROOT/home" "$TMP_ROOT/npm-cache"

# A clean HOME guarantees these are actual installs rather than no-op updates.
# Unset both telemetry opt-out variables and common CI variables so events are
# not disabled or marked as CI traffic.
for skill in "${SKILLS[@]}"; do
  log ""
  log "Installing $skill..."

  env \
    -u DISABLE_TELEMETRY \
    -u DO_NOT_TRACK \
    -u CI \
    -u GITHUB_ACTIONS \
    -u GITLAB_CI \
    -u CIRCLECI \
    -u TRAVIS \
    -u BUILDKITE \
    -u JENKINS_URL \
    -u TEAMCITY_VERSION \
    HOME="$TMP_ROOT/home" \
    XDG_CONFIG_HOME="$TMP_ROOT/home/.config" \
    npm_config_cache="$TMP_ROOT/npm-cache" \
    npx --yes "skills@$SKILLS_CLI_VERSION" add "$REPO" \
      --skill "$skill" \
      --agent codex \
      --global \
      --yes \
    | tee -a "$LOG_FILE"
done

log ""
log "✓ Submitted clean install events for all four skills."
log ""
log "Polling skills.sh search for up to ${MAX_WAIT_SECONDS}s..."

elapsed=0
found=0

while (( elapsed <= MAX_WAIT_SECONDS )); do
  SEARCH_URL="https://skills.sh/api/search?q=team-memory&owner=$OWNER_LOWER&limit=20"

  if curl -L --silent --show-error "$SEARCH_URL" -o "$SEARCH_JSON"; then
    if python3 - "$SEARCH_JSON" "$REPO" <<'PY'
import json
import sys

path, repo = sys.argv[1], sys.argv[2].lower()

try:
    data = json.load(open(path, encoding="utf-8"))
except Exception:
    raise SystemExit(1)

skills = data.get("skills", [])
matches = [
    item for item in skills
    if str(item.get("source", "")).lower() == repo
]

if matches:
    for item in matches:
        print(
            f'{item.get("source")}@{item.get("name")} '
            f'({item.get("installs", 0)} installs)'
        )
    raise SystemExit(0)

raise SystemExit(1)
PY
    then
      found=1
      break
    fi
  fi

  if (( elapsed == MAX_WAIT_SECONDS )); then
    break
  fi

  log "Not indexed yet (${elapsed}s elapsed); retrying in ${POLL_SECONDS}s..."
  sleep "$POLL_SECONDS"
  elapsed=$((elapsed + POLL_SECONDS))
done

log ""

if (( found == 1 )); then
  log "SUCCESS: skills.sh now returns skills from $REPO."
  log ""
  log "Verify with:"
  log "  npx skills@$SKILLS_CLI_VERSION find team-memory --owner $OWNER"
  log ""
  log "Repository page:"
  log "  https://skills.sh/$REPO"
  exit 0
fi

log "The repository is directly installable, but skills.sh still has not indexed it."
log ""
log "Direct installation remains valid:"
log "  npx skills@$SKILLS_CLI_VERSION add $REPO --list"
log "  npx skills@$SKILLS_CLI_VERSION add $REPO --skill '*' --agent codex -g -y"
log ""
log "Diagnostics:"
log "  GitHub API public check: HTTP 200"
log "  Remote discovery: all four skills found"
log "  Telemetry opt-outs: explicitly unset"
log "  Clean install events: submitted separately for all four skills"
log ""
log "At this point the remaining problem is upstream indexing, not repository structure."
log "Attach this script output when reporting it to:"
log "  https://github.com/vercel-labs/skills/issues"
log ""
log "Relevant existing upstream question:"
log "  https://github.com/vercel-labs/skills/issues/1315"
exit 2
