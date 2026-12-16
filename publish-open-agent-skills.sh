#!/usr/bin/env bash
set -Eeuo pipefail

# Publish and validate the Team Project Memory skills repository.
#
# Run from the root of meharajM/context-machine:
#   bash publish-open-agent-skills.sh
#
# Optional environment variables:
#   REPO=owner/repo          GitHub repository (default: meharajM/context-machine)
#   VERSION=0.2.0            Skills/package release version
#   PUSH_CHANGES=0           Prepare and validate without committing/pushing
#   CREATE_RELEASE=0         Skip GitHub tag/release creation
#   PUBLISH_NPM=1            Publish the skill-only npm package without prompting
#   PUBLISH_NPM=0            Never publish npm (default is to ask in an interactive terminal)
#   SKIP_GLOBAL_INSTALL=1    Do not install the skills globally into Codex
#
# The skills.sh index is telemetry-driven and cached. This script submits a real
# CLI installation with telemetry enabled, but search results may not appear
# immediately after the first install.

REPO="${REPO:-meharajM/context-machine}"
OWNER="${REPO%%/*}"
REPO_NAME="${REPO##*/}"
VERSION="${VERSION:-0.2.0}"
PUSH_CHANGES="${PUSH_CHANGES:-1}"
CREATE_RELEASE="${CREATE_RELEASE:-1}"
PUBLISH_NPM="${PUBLISH_NPM:-ask}"
SKIP_GLOBAL_INSTALL="${SKIP_GLOBAL_INSTALL:-0}"

SKILLS=(
  team-project-memory
  team-memory-search
  team-memory-capture
  team-memory-maintenance
)

ROOT_SKILLS_DIR="skills"
PACKAGE_DIR="packages/team-project-memory-skill"
PACKAGE_SKILLS_DIR="${PACKAGE_DIR}/skills"
PLUGIN_DIR="plugins/team-project-memory"
PLUGIN_SKILLS_DIR="${PLUGIN_DIR}/skills"

DESCRIPTION="Token-efficient shared project memory skills for developers and AI coding agents."
SKILLS_SH_URL="https://skills.sh/${REPO}"
RELEASE_TAG="skills-v${VERSION}"

info() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
ok()   { printf '\033[1;32m✓\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m!\033[0m %s\n' "$*" >&2; }
die()  { printf '\033[1;31mError:\033[0m %s\n' "$*" >&2; exit 1; }

on_error() {
  local exit_code=$?
  warn "Stopped on line ${BASH_LINENO[0]} with exit code ${exit_code}."
  exit "$exit_code"
}
trap on_error ERR

require_command() {
  command -v "$1" >/dev/null 2>&1 || die "Required command not found: $1"
}

ensure_gh() {
  if command -v gh >/dev/null 2>&1; then
    return
  fi

  if command -v brew >/dev/null 2>&1; then
    info "Installing GitHub CLI with Homebrew"
    brew install gh
  else
    die "GitHub CLI is required. Install it from https://cli.github.com/ and rerun."
  fi
}

require_repo_root() {
  git rev-parse --is-inside-work-tree >/dev/null 2>&1 ||
    die "Run this script from inside the repository."

  local root
  root="$(git rev-parse --show-toplevel)"
  cd "$root"

  [[ -f package.json ]] || die "package.json not found at repository root."
  [[ -d "$ROOT_SKILLS_DIR" ]] || die "skills/ directory not found."
  [[ -d "$PACKAGE_DIR" ]] || die "${PACKAGE_DIR} not found."
  [[ -d "$PLUGIN_DIR" ]] || die "${PLUGIN_DIR} not found."

  for skill in "${SKILLS[@]}"; do
    [[ -f "${ROOT_SKILLS_DIR}/${skill}/SKILL.md" ]] ||
      die "Missing canonical skill: ${ROOT_SKILLS_DIR}/${skill}/SKILL.md"
  done
}

require_clean_tree() {
  local root script_path script_rel status
  root="$(git rev-parse --show-toplevel)"
  script_path="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")"
  status="$(git status --porcelain)"

  # Allow this downloaded helper script to be untracked inside the repository.
  if [[ "$script_path" == "$root/"* ]]; then
    script_rel="${script_path#"$root/"}"
    status="$(printf '%s\n' "$status" | grep -vF "?? ${script_rel}" || true)"
  fi

  if [[ -n "$status" ]]; then
    printf '%s\n' "$status"
    die "Working tree is not clean. Commit, stash, or remove unrelated changes first."
  fi
}

ensure_public_repo_and_auth() {
  gh auth status >/dev/null 2>&1 || {
    if [[ -t 0 ]]; then
      info "Authenticating GitHub CLI"
      gh auth login
    else
      die "GitHub CLI is not authenticated. Run 'gh auth login' and rerun."
    fi
  }

  local visibility
  visibility="$(gh repo view "$REPO" --json visibility --jq '.visibility')"
  [[ "$visibility" == "PUBLIC" ]] ||
    die "${REPO} is not public. Public visibility is required for open discovery."
}

write_license() {
  info "Ensuring a root MIT LICENSE exists"
  cat > LICENSE <<'LICENSE_TEXT'
MIT License

Copyright (c) 2026 MeharajM

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
LICENSE_TEXT
}

update_skill_frontmatter() {
  info "Adding open-source metadata to canonical SKILL.md files"

  VERSION="$VERSION" python3 <<'PY'
from pathlib import Path
import os
import re

version = os.environ["VERSION"]
skills = [
    "team-project-memory",
    "team-memory-search",
    "team-memory-capture",
    "team-memory-maintenance",
]

for name in skills:
    path = Path("skills") / name / "SKILL.md"
    text = path.read_text(encoding="utf-8")

    match = re.match(r"\A---\n(.*?)\n---\n", text, flags=re.S)
    if not match:
        raise SystemExit(f"{path}: missing YAML frontmatter")

    body = match.group(1)
    lines = body.splitlines()

    # Remove fields managed by this script so reruns remain idempotent.
    managed = {"license:", "metadata:"}
    cleaned = []
    skipping_metadata = False

    for line in lines:
        if line.startswith("metadata:"):
            skipping_metadata = True
            continue
        if skipping_metadata:
            if line.startswith("  "):
                continue
            skipping_metadata = False
        if line.startswith("license:"):
            continue
        cleaned.append(line)

    # Append optional standard metadata after the required name/description.
    cleaned.extend([
        "license: MIT",
        "metadata:",
        "  author: meharajM",
        f'  version: "{version}"',
        "  repository: meharajM/context-machine",
    ])

    updated_frontmatter = "\n".join(cleaned)
    updated = f"---\n{updated_frontmatter}\n---\n" + text[match.end():]
    path.write_text(updated, encoding="utf-8")
PY
}

sync_skill_mirrors() {
  info "Synchronizing canonical skills into npm and Codex plugin mirrors"

  mkdir -p "$PACKAGE_SKILLS_DIR" "$PLUGIN_SKILLS_DIR"

  for skill in "${SKILLS[@]}"; do
    rm -rf "${PACKAGE_SKILLS_DIR:?}/${skill}"
    rm -rf "${PLUGIN_SKILLS_DIR:?}/${skill}"
    cp -R "${ROOT_SKILLS_DIR}/${skill}" "${PACKAGE_SKILLS_DIR}/${skill}"
    cp -R "${ROOT_SKILLS_DIR}/${skill}" "${PLUGIN_SKILLS_DIR}/${skill}"
  done
}

write_skills_config() {
  info "Writing skills.sh repository-page configuration"
  cat > skills.sh.json <<'JSON'
{
  "$schema": "https://skills.sh/schemas/skills.sh.schema.json",
  "notGrouped": "bottom",
  "groupings": [
    {
      "title": "Team Project Memory",
      "description": "Token-efficient shared project memory split into routing, retrieval, capture, and maintenance skills.",
      "skills": [
        "team-project-memory",
        "team-memory-search",
        "team-memory-capture",
        "team-memory-maintenance"
      ]
    }
  ]
}
JSON
}

write_readmes() {
  info "Updating discovery and installation documentation"

  REPO="$REPO" VERSION="$VERSION" python3 <<'PY'
from pathlib import Path
import os

repo = os.environ["REPO"]
version = os.environ["VERSION"]
skills_url = f"https://skills.sh/{repo}"

root_path = Path("README.md")
root_text = root_path.read_text(encoding="utf-8")
marker = "## Optional ContextEngine MCP"
if marker not in root_text:
    raise SystemExit(f"README.md: expected marker not found: {marker}")

suffix = root_text.split(marker, 1)[1].lstrip("\n")

header = f"""# Team Project Memory Skills

[![skills.sh](https://skills.sh/b/{repo})]({skills_url})
[![Agent Skills](https://img.shields.io/badge/Agent%20Skills-open%20standard-111827)](https://agentskills.io)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

Four token-efficient, git-backed Agent Skills that help developers and AI coding agents reuse project knowledge instead of repeating investigation.

| Skill | Purpose | Implicit use |
|---|---|---:|
| `team-project-memory` | Routes a task to the smallest specialized memory skill | Yes |
| `team-memory-search` | Searches validated project learnings before investigation | Yes, read-only |
| `team-memory-capture` | Drafts compact verified reusable learnings | No |
| `team-memory-maintenance` | Sets up and maintains the shared memory store | No |

These skills follow the open [Agent Skills specification](https://agentskills.io/specification) and do not require the optional ContextEngine MCP server.

## Install

### List the repository's skills

```bash
npx skills add {repo} --list
```

### Install all four skills for all supported agents

```bash
npx skills add {repo} --all
```

### Install all four skills for Codex

```bash
npx skills add {repo} --skill '*' --agent codex -g -y
```

### Install one skill

```bash
npx skills add {repo} --skill team-memory-search --agent codex -g -y
```

### Use without installing

```bash
npx skills use {repo} --skill team-memory-search --agent codex
```

## Discover

After the repository has been seen by skills.sh telemetry:

- Repository page: <{skills_url}>
- Search: `npx skills find team-memory --owner {repo.split('/')[0]}`

The skills.sh index is telemetry-driven and cached, so first-time search results can appear after the initial installation rather than immediately.

## Codex plugin bundle

Install all four skills as one Codex plugin:

```bash
codex plugin marketplace add {repo} --ref main
codex plugin add team-project-memory@context-machine-team
```

After installation, start a new Codex thread so the skill list refreshes.

## Skill-only npm package

The optional npm discovery package mirrors the same four skills:

```bash
npm view @mhrj/team-project-memory-skill
```

Current repository package version: `{version}`.

"""

root_path.write_text(header + marker + "\n\n" + suffix, encoding="utf-8")

package_readme = f"""# Team Project Memory Skills

Four token-efficient open Agent Skills for retrieving, capturing, and maintaining reusable project knowledge.

- `team-project-memory`: routing
- `team-memory-search`: read-only retrieval
- `team-memory-capture`: verified learning capture
- `team-memory-maintenance`: setup and maintenance

## Install from GitHub

```bash
npx skills add {repo} --all
```

Install only the search skill for Codex:

```bash
npx skills add {repo} --skill team-memory-search --agent codex -g -y
```

List discovered skills:

```bash
npx skills add {repo} --list
```

The skills follow the open Agent Skills specification, are licensed under MIT, and work without the optional ContextEngine MCP server.
"""

Path("packages/team-project-memory-skill/README.md").write_text(
    package_readme, encoding="utf-8"
)
Path("TEAM_MEMORY_SKILLS.md").write_text(package_readme, encoding="utf-8")
PY
}

update_package_metadata() {
  info "Aligning package and plugin versions and metadata"

  VERSION="$VERSION" python3 <<'PY'
from pathlib import Path
import json
import os

version = os.environ["VERSION"]

package_path = Path("packages/team-project-memory-skill/package.json")
package = json.loads(package_path.read_text(encoding="utf-8"))
package["version"] = version
package["description"] = (
    "Token-efficient open Agent Skills for shared project-memory retrieval, "
    "capture, and maintenance"
)
package["homepage"] = "https://skills.sh/meharajM/context-machine"
package["license"] = "MIT"
package["files"] = ["README.md", "skills", "LICENSE"]
package_path.write_text(json.dumps(package, indent=2) + "\n", encoding="utf-8")

plugin_path = Path("plugins/team-project-memory/.codex-plugin/plugin.json")
plugin = json.loads(plugin_path.read_text(encoding="utf-8"))
plugin["version"] = version
plugin["description"] = (
    "Token-efficient open Agent Skills for shared project memory"
)
plugin["homepage"] = "https://skills.sh/meharajM/context-machine"
plugin["license"] = "MIT"
plugin_path.write_text(json.dumps(plugin, indent=2) + "\n", encoding="utf-8")
PY

  cp LICENSE "${PACKAGE_DIR}/LICENSE"
}

write_validation_script() {
  info "Adding a no-dependency Agent Skills validator"

  mkdir -p scripts
  cat > scripts/validate-agent-skills.py <<'PY'
#!/usr/bin/env python3
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

EXPECTED = [
    "team-project-memory",
    "team-memory-search",
    "team-memory-capture",
    "team-memory-maintenance",
]
NAME_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")


def parse_frontmatter(path: Path) -> dict[str, object]:
    text = path.read_text(encoding="utf-8")
    if not text.startswith("---\n"):
        raise ValueError("missing opening YAML delimiter")

    try:
        frontmatter, body = text[4:].split("\n---\n", 1)
    except ValueError as exc:
        raise ValueError("missing closing YAML delimiter") from exc

    data: dict[str, object] = {}
    metadata: dict[str, str] | None = None

    for raw in frontmatter.splitlines():
        if not raw.strip() or raw.lstrip().startswith("#"):
            continue

        if raw.startswith("  ") and metadata is not None:
            key, sep, value = raw.strip().partition(":")
            if not sep:
                raise ValueError(f"invalid metadata line: {raw}")
            metadata[key.strip()] = value.strip().strip('"')
            continue

        metadata = None
        key, sep, value = raw.partition(":")
        if not sep:
            raise ValueError(f"invalid frontmatter line: {raw}")

        key = key.strip()
        value = value.strip().strip('"')
        if key == "metadata":
            metadata = {}
            data[key] = metadata
        else:
            data[key] = value

    if not body.strip():
        raise ValueError("empty skill body")
    return data


def validate_skill(root: Path, name: str) -> list[str]:
    errors: list[str] = []
    path = root / name / "SKILL.md"

    if not path.is_file():
        return [f"{path}: missing"]

    try:
        data = parse_frontmatter(path)
    except Exception as exc:
        return [f"{path}: {exc}"]

    actual_name = data.get("name")
    description = data.get("description")
    license_name = data.get("license")
    metadata = data.get("metadata")

    if actual_name != name:
        errors.append(f"{path}: name must equal directory name {name!r}")
    if not isinstance(actual_name, str) or not NAME_RE.fullmatch(actual_name):
        errors.append(f"{path}: invalid skill name")
    if not isinstance(description, str) or not (1 <= len(description) <= 1024):
        errors.append(f"{path}: description must contain 1-1024 characters")
    if license_name != "MIT":
        errors.append(f"{path}: expected license: MIT")
    if not isinstance(metadata, dict):
        errors.append(f"{path}: metadata mapping is required by this repository")
    else:
        if metadata.get("author") != "meharajM":
            errors.append(f"{path}: metadata.author must be meharajM")
        if metadata.get("repository") != "meharajM/context-machine":
            errors.append(
                f"{path}: metadata.repository must be meharajM/context-machine"
            )

    return errors


def compare_trees(left: Path, right: Path) -> list[str]:
    errors: list[str] = []
    for name in EXPECTED:
        left_files = {
            p.relative_to(left / name): p.read_bytes()
            for p in (left / name).rglob("*")
            if p.is_file()
        }
        right_files = {
            p.relative_to(right / name): p.read_bytes()
            for p in (right / name).rglob("*")
            if p.is_file()
        }

        if left_files.keys() != right_files.keys():
            errors.append(f"{left / name} and {right / name}: file sets differ")
            continue

        for relpath, content in left_files.items():
            if right_files[relpath] != content:
                errors.append(
                    f"{left / name / relpath} differs from {right / name / relpath}"
                )
    return errors


def main() -> int:
    errors: list[str] = []
    canonical = Path("skills")
    package = Path("packages/team-project-memory-skill/skills")
    plugin = Path("plugins/team-project-memory/skills")

    for name in EXPECTED:
        errors.extend(validate_skill(canonical, name))

    errors.extend(compare_trees(canonical, package))
    errors.extend(compare_trees(canonical, plugin))

    skills_config = json.loads(Path("skills.sh.json").read_text(encoding="utf-8"))
    configured = skills_config["groupings"][0]["skills"]
    if configured != EXPECTED:
        errors.append("skills.sh.json does not list the expected skills in order")

    package_json = json.loads(
        Path("packages/team-project-memory-skill/package.json").read_text(
            encoding="utf-8"
        )
    )
    plugin_json = json.loads(
        Path("plugins/team-project-memory/.codex-plugin/plugin.json").read_text(
            encoding="utf-8"
        )
    )

    if package_json.get("license") != "MIT":
        errors.append("skill package must declare MIT")
    if plugin_json.get("license") != "MIT":
        errors.append("Codex plugin must declare MIT")
    if package_json.get("version") != plugin_json.get("version"):
        errors.append("skill package and plugin versions differ")

    if errors:
        print("Agent Skills validation failed:", file=sys.stderr)
        for error in errors:
            print(f"- {error}", file=sys.stderr)
        return 1

    print("Agent Skills validation passed.")
    print("Skills:")
    for name in EXPECTED:
        print(f"- {name}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
PY
  chmod +x scripts/validate-agent-skills.py
}

write_ci_workflow() {
  info "Adding GitHub Actions validation"

  mkdir -p .github/workflows
  cat > .github/workflows/agent-skills.yml <<'YAML'
name: Agent Skills

on:
  push:
    branches: [main]
    paths:
      - "skills/**"
      - "packages/team-project-memory-skill/**"
      - "plugins/team-project-memory/**"
      - "scripts/validate-agent-skills.py"
      - "skills.sh.json"
      - ".github/workflows/agent-skills.yml"
  pull_request:
    paths:
      - "skills/**"
      - "packages/team-project-memory-skill/**"
      - "plugins/team-project-memory/**"
      - "scripts/validate-agent-skills.py"
      - "skills.sh.json"
      - ".github/workflows/agent-skills.yml"
  workflow_dispatch:

permissions:
  contents: read

jobs:
  validate:
    runs-on: ubuntu-latest

    steps:
      - uses: actions/checkout@v4

      - uses: actions/setup-node@v4
        with:
          node-version: 22

      - uses: actions/setup-python@v5
        with:
          python-version: "3.12"

      - name: Validate frontmatter and mirrors
        run: python3 scripts/validate-agent-skills.py

      - name: Verify Skills CLI discovery
        shell: bash
        run: |
          set -euo pipefail
          npx --yes skills@latest add . --list | tee /tmp/skills-list.txt
          for skill in \
            team-project-memory \
            team-memory-search \
            team-memory-capture \
            team-memory-maintenance
          do
            grep -q "$skill" /tmp/skills-list.txt
          done

      - name: Verify npm package contents
        working-directory: packages/team-project-memory-skill
        run: npm pack --dry-run
YAML
}

ensure_gitignore() {
  info "Ensuring generated and platform files are ignored"
  touch .gitignore

  for pattern in ".DS_Store" "*.patch"; do
    grep -qxF "$pattern" .gitignore || printf '\n%s\n' "$pattern" >> .gitignore
  done
}

validate_locally() {
  info "Validating all skill files and mirrors"
  python3 scripts/validate-agent-skills.py

  info "Checking JSON syntax"
  python3 -m json.tool skills.sh.json >/dev/null
  python3 -m json.tool "${PACKAGE_DIR}/package.json" >/dev/null
  python3 -m json.tool "${PLUGIN_DIR}/.codex-plugin/plugin.json" >/dev/null

  info "Checking Skills CLI discovery from the local repository"
  local output
  output="$(mktemp)"
  npx --yes skills@latest add . --list | tee "$output"

  for skill in "${SKILLS[@]}"; do
    grep -q "$skill" "$output" ||
      die "Skills CLI did not discover ${skill} from the local repository."
  done

  rm -f "$output"

  info "Checking the skill-only npm package"
  (
    cd "$PACKAGE_DIR"
    npm pack --dry-run
  )
}

set_github_metadata() {
  info "Updating GitHub description, homepage, and topics"
  gh repo edit "$REPO" \
    --description "$DESCRIPTION" \
    --homepage "$SKILLS_SH_URL"

  local topics_json
  topics_json="$(mktemp)"

  cat > "$topics_json" <<'JSON'
{
  "names": [
    "agent-skills",
    "ai-agents",
    "team-memory",
    "project-memory",
    "shared-memory",
    "multi-agent",
    "codex",
    "claude-code",
    "cursor",
    "github-copilot",
    "debugging",
    "skills-sh"
  ]
}
JSON

  gh api \
    --method PUT \
    -H "Accept: application/vnd.github+json" \
    "repos/${REPO}/topics" \
    --input "$topics_json" >/dev/null

  rm -f "$topics_json"
}

commit_and_push() {
  if [[ "$PUSH_CHANGES" != "1" ]]; then
    warn "PUSH_CHANGES=${PUSH_CHANGES}; leaving changes uncommitted."
    git status --short
    return
  fi

  info "Committing and pushing repository changes"
  git add \
    .gitignore \
    .github/workflows/agent-skills.yml \
    LICENSE \
    README.md \
    TEAM_MEMORY_SKILLS.md \
    skills.sh.json \
    scripts/validate-agent-skills.py \
    skills \
    packages/team-project-memory-skill \
    plugins/team-project-memory

  if git diff --cached --quiet; then
    ok "No repository changes needed"
  else
    git diff --cached --check
    git commit -m "chore: publish open agent skills"
  fi

  local branch
  branch="$(git branch --show-current)"
  [[ -n "$branch" ]] || die "Detached HEAD is not supported."
  git push origin "$branch"
}

create_release() {
  if [[ "$CREATE_RELEASE" != "1" || "$PUSH_CHANGES" != "1" ]]; then
    warn "Skipping GitHub release creation."
    return
  fi

  info "Ensuring GitHub release ${RELEASE_TAG} exists"

  if ! git rev-parse "$RELEASE_TAG" >/dev/null 2>&1; then
    git tag -a "$RELEASE_TAG" -m "Team Project Memory Skills ${VERSION}"
    git push origin "$RELEASE_TAG"
  fi

  if ! gh release view "$RELEASE_TAG" --repo "$REPO" >/dev/null 2>&1; then
    gh release create "$RELEASE_TAG" \
      --repo "$REPO" \
      --title "Team Project Memory Skills ${VERSION}" \
      --notes "Open Agent Skills release containing team-project-memory, team-memory-search, team-memory-capture, and team-memory-maintenance."
  fi
}

maybe_publish_npm() {
  local current=""
  current="$(npm view @mhrj/team-project-memory-skill version 2>/dev/null || true)"

  if [[ "$current" == "$VERSION" ]]; then
    ok "npm package is already published at ${VERSION}"
    return
  fi

  local should_publish="$PUBLISH_NPM"

  if [[ "$should_publish" == "ask" ]]; then
    if [[ -t 0 ]]; then
      printf 'Publish @mhrj/team-project-memory-skill@%s to npm now? [y/N] ' "$VERSION"
      read -r answer
      case "$answer" in
        y|Y|yes|YES) should_publish=1 ;;
        *) should_publish=0 ;;
      esac
    else
      should_publish=0
    fi
  fi

  if [[ "$should_publish" != "1" ]]; then
    warn "npm currently has ${current:-no published version}; repository package is ${VERSION}."
    warn "Rerun with PUBLISH_NPM=1 after 'npm login' to publish it."
    return
  fi

  npm whoami >/dev/null 2>&1 ||
    die "npm authentication is required. Run 'npm login' and rerun with PUBLISH_NPM=1."

  info "Publishing @mhrj/team-project-memory-skill@${VERSION}"
  (
    cd "$PACKAGE_DIR"
    npm publish --access public
  )
}

submit_skills_telemetry() {
  if [[ "$PUSH_CHANGES" != "1" ]]; then
    warn "Skipping remote skills.sh submission because PUSH_CHANGES is disabled."
    return
  fi

  info "Confirming remote GitHub discovery"
  npx --yes skills@latest add "$REPO" --list

  if [[ "$SKIP_GLOBAL_INSTALL" == "1" ]]; then
    warn "SKIP_GLOBAL_INSTALL=1; not submitting an installation event."
    return
  fi

  # skills.sh uses anonymous Skills CLI telemetry. Ensure this one command is
  # not opted out, then install every skill into Codex.
  info "Installing all four skills into Codex to submit skills.sh telemetry"
  (
    unset DISABLE_TELEMETRY
    npx --yes skills@latest add "$REPO" \
      --skill '*' \
      --agent codex \
      -g \
      -y
  )

  npx --yes skills@latest list -g -a codex || true
}

check_discoverability() {
  info "Checking skills.sh discovery"

  local find_output
  find_output="$(mktemp)"

  if npx --yes skills@latest find team-memory --owner "$OWNER" \
      | tee "$find_output"; then
    :
  fi

  if grep -qiE \
    'team-project-memory|team-memory-search|team-memory-capture|team-memory-maintenance' \
    "$find_output"; then
    ok "The skills are visible through 'skills find'."
  else
    warn "The installation event was submitted, but skills.sh search has not indexed it yet."
    warn "This is expected for a first-time repository because indexing and page caches are asynchronous."
  fi

  rm -f "$find_output"

  if curl -fsSL "$SKILLS_SH_URL" >/dev/null 2>&1; then
    ok "skills.sh repository page responds: ${SKILLS_SH_URL}"
  else
    warn "skills.sh repository page is not available yet: ${SKILLS_SH_URL}"
  fi
}

print_summary() {
  cat <<EOF

Completed open Agent Skills publication workflow.

Repository:
  https://github.com/${REPO}

Direct installation:
  npx skills add ${REPO} --all

Codex installation:
  npx skills add ${REPO} --skill '*' --agent codex -g -y

skills.sh:
  ${SKILLS_SH_URL}

Search:
  npx skills find team-memory --owner ${OWNER}

The repository is now structured, validated, documented, licensed, tagged,
and submitted to skills.sh telemetry. If search still returns no result,
rerun only the final installation/search after the skills.sh cache refreshes:

  unset DISABLE_TELEMETRY
  npx skills add ${REPO} --skill '*' --agent codex -g -y
  npx skills find team-memory --owner ${OWNER}
EOF
}

main() {
  require_command git
  require_command python3
  require_command node
  require_command npm
  require_command npx
  require_command curl
  ensure_gh

  require_repo_root
  require_clean_tree
  ensure_public_repo_and_auth

  write_license
  update_skill_frontmatter
  sync_skill_mirrors
  write_skills_config
  write_readmes
  update_package_metadata
  write_validation_script
  write_ci_workflow
  ensure_gitignore

  validate_locally
  set_github_metadata
  commit_and_push
  create_release
  maybe_publish_npm
  submit_skills_telemetry
  check_discoverability
  print_summary
}

main "$@"
