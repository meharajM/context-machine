# Context Machine

[![skills.sh](https://skills.sh/b/meharajM/context-machine)](https://skills.sh/meharajM/context-machine)
[![Agent Skills](https://img.shields.io/badge/Agent%20Skills-open%20standard-111827)](https://agentskills.io)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

## Context Machine Memory

Pick up coding work in another AI agent. Context Machine Memory keeps short task checkpoints, decisions and evidence in a private local SQLite store. It works within an enrolled Git worktree.

![A coding robot saves a checklist to a locked local store; another robot reads it and continues.](docs/images/context-machine-workflow.png)

**How it works** — Agent A saves a milestone. The local store keeps the goal, decisions and next step. Agent B requests a resume brief, checks the current files and continues.

### Install

From the Git project where you want to use your agents, run

```sh
npx @mhrj/context-machine
```

The setup wizard detects Codex, Claude Code, OpenCode and Copilot. Press Enter to configure all detected agents, or select numbers from the menu. VS Code Copilot is detected through the editor CLI, its extension directory or the bundled extension. Setup enrolls the project and installs the selected hooks and skills in the current worktree. Review the hooks and approve project trust in each agent when prompted.

For noninteractive setup, use `npx @mhrj/context-machine setup --yes`. To select one integration, use `npx @mhrj/context-machine setup --client codex` after `npx @mhrj/context-machine enroll`. Supported client names are `codex`, `claude`, `opencode` and `copilot`. Setup currently supports macOS and Linux.

The CLI copies its runtime to `~/.context-machine-cli` so installed hooks continue working after the npm cache is cleared. Memory stays in `~/.context-machine-memory`. Run the wizard in each worktree that needs hooks. To inspect or remove a setup, use `npx @mhrj/context-machine doctor --client codex` or `npx @mhrj/context-machine uninstall --client codex`.

**Release status** — The standalone npm package is prepared in this checkout and must be published before the `npx` command works from the registry. To use the current checkout immediately, follow the source installation below.

A local package is available after `npm run build:cli` and `npm pack ./packages/context-machine-cli`. From your target project, run `npx --package /absolute/path/to/mhrj-context-machine-0.1.0.tgz context-machine`.

### Install from source

You need Git, Node.js 24 or newer, and an AI coding agent such as Codex or OpenCode.

```sh
git clone https://github.com/meharajM/context-machine.git
cd context-machine
npm ci
npm run build
CM="$(pwd)/build/context-memory/cli.js"
```

Keep this terminal open so `CM` remains set. Go to the Git project you want to use, then enroll it and preview the setup.

To use the interactive installer from this checkout, run `npm run build:cli` here, then from your target project run `node /absolute/path/to/context-machine/packages/context-machine-cli/dist/build/context-memory/cli.js`. The release package is in `packages/context-machine-cli`.

```sh
cd /path/to/your/git-project
node "$CM" enroll
node "$CM" setup --client codex --dry-run
node "$CM" setup --client codex
node "$CM" doctor --client codex
```

Review the generated hooks and approve project trust when your agent asks. For Codex CLI, give it access to the private store when starting it

```sh
codex --add-dir "$HOME/.context-machine-memory"
```

For OpenCode, GitHub Copilot or Claude Code, replace `codex` in the setup and doctor commands with `opencode`, `copilot` or `claude`. Host permissions and supported hooks vary. See the [verification guide](docs/personal-context-memory.md) for tested versions and limitations.

### Use it

1. Start a coding task in your agent. Ask it to save progress at a milestone if it has not saved automatically.
2. Open another agent in the **same Git project** and say **“Continue where I left off.”** Branches and worktrees share project memory.
3. Check the brief and current files. If several tasks are open, select the one you want.

To inspect or resume manually

```sh
node "$CM" list
node "$CM" resume TASK_ID
node "$CM" preview TASK_ID
```

Replace `TASK_ID` with an ID from `list`. Review a proposed decision in your own terminal with `node "$CM" review TASK_ID`. Use `history TASK_ID` to see earlier choices and `finish TASK_ID` to close a completed task.

If nothing was saved, create a checkpoint manually. Replace `TASK_ID` and `revision` with the values returned by `start`.

```sh
printf '%s' '{"goal":"Fix retry handling"}' | node "$CM" start
printf '%s' '{"id":"TASK_ID","revision":1,"eventId":"retry-1","delta":{"done":["Found the failure"],"next":"Run retry tests"}}' | node "$CM" checkpoint
```

Run `node "$CM" rules` to see project instructions and their source branch and worktree. When instructions conflict, review can override the old rules or keep both. Agents should show both whenever the conflict is relevant.

Memory stays on your machine by default in `~/.context-machine-memory`. Your agent may send retrieved context to its model provider. Keep secrets out of checkpoints. To remove an integration, run `node "$CM" uninstall --client codex`. This leaves your saved tasks intact.

## Team memory skills and ContextEngine MCP

Capture structured project context and let AI coding agents retrieve or act on it later.

This repo currently ships text capture/storage and an MCP server for project context. Recorder, audio storage/upload, transcription, and a mobile UI are future client work.

| Skill | Purpose | Implicit use |
|---|---|---:|
| `team-project-memory` | Routes project-context work to the smallest specialized skill | Yes |
| `team-memory-search` | Searches stored project context before investigation | Yes, read-only |
| `team-memory-capture` | Drafts compact verified reusable learnings | No |
| `team-memory-maintenance` | Sets up and maintains the project-context store | No |

These skills follow the open [Agent Skills specification](https://agentskills.io/specification) and do not require the ContextEngine MCP server.

## Current boundary

- Available now: text capture/storage, MCP tools and resources, and the packaged skills in this repo.
- Future client work: recorder, audio upload/storage, transcription, and a mobile UI.
- Not promised here: automatic voice capture or working iOS integration.

Direct skill pages:

- [`team-project-memory`](https://skills.sh/meharajM/context-machine/team-project-memory)
- [`team-memory-search`](https://skills.sh/meharajM/context-machine/team-memory-search)
- [`team-memory-capture`](https://skills.sh/meharajM/context-machine/team-memory-capture)
- [`team-memory-maintenance`](https://skills.sh/meharajM/context-machine/team-memory-maintenance)

These skills follow the open [Agent Skills specification](https://agentskills.io/specification) and do not require the optional ContextEngine MCP server.


## Install

### List the repository's skills

```bash
npx skills add meharajM/context-machine --list
```

### Install all four skills for all supported agents

```bash
npx skills add meharajM/context-machine --all
```

### Install all four skills for Codex

```bash
npx skills add meharajM/context-machine --skill '*' --agent codex -g -y
```

### Install one skill

```bash
npx skills add meharajM/context-machine --skill team-memory-search --agent codex -g -y
```

### Use without installing

```bash
npx skills use meharajM/context-machine --skill team-memory-search --agent codex
```

## Discover

After the repository has been seen by skills.sh telemetry:

- Repository page: <https://skills.sh/meharajM/context-machine>
- Search: `npx skills find team-memory --owner meharajM`

The skills.sh index is telemetry-driven and cached, so first-time search results can appear after the initial installation rather than immediately.

## Codex plugin bundle

Install all four skills as one Codex plugin:

```bash
codex plugin marketplace add meharajM/context-machine --ref main
codex plugin add team-project-memory@context-machine-team
```

After installation, start a new Codex thread so the skill list refreshes.

## Skill-only npm package

The optional npm discovery package mirrors the same four skills:

```bash
npm view @mhrj/team-project-memory-skill
```

Current repository package version: `0.2.0`.

## ContextEngine MCP

This repo also contains the ContextEngine MCP server. It is the current text/project-context host for capture, read, search, and patch workflows.

```bash
npm install -g @mhrj/contextengine-mcp
```

Or run it without a global install:

```bash
npx -y @mhrj/contextengine-mcp
```

## MCP config

```json
{
  "mcpServers": {
    "contextengine": {
      "command": "npx",
      "args": ["-y", "@mhrj/contextengine-mcp"]
    }
  }
}
```

To store data somewhere other than `~/.contextengine`, pass `--root`:

```json
{
  "mcpServers": {
    "contextengine": {
      "command": "npx",
      "args": ["-y", "@mhrj/contextengine-mcp", "--root", "/path/to/context-root"]
    }
  }
}
```

## Configuration

Config is loaded from `~/.contextengine.json` by default, with env vars overriding file values and `--root` taking final precedence.

Example config:

```json
{
  "root": "~/.contextengine",
  "sync": {
    "mode": "git",
    "repo": "git@github.com:you/context.git",
    "branch": "main",
    "autoPush": true
  },
  "storage": {
    "mode": "global"
  },
  "patches": {
    "expiryDays": 30
  }
}
```

Example env vars:

```bash
CONTEXT_ENGINE_ROOT=~/.contextengine
CONTEXT_ENGINE_SYNC_MODE=git
CONTEXT_ENGINE_GIT_REPO=git@github.com:you/context.git
CONTEXT_ENGINE_GIT_BRANCH=main
CONTEXT_ENGINE_GDRIVE_FOLDER_ID=folder-id
CONTEXT_ENGINE_GDRIVE_CREDENTIALS=~/.contextengine/.gdrive-credentials.json
```

## Context tools

| Tool | Purpose |
|------|---------|
| `init_context` | Create a new project context with default sections and directories. |
| `read_context` | Read the full `context.md` or a single topic section. |
| `append_capture` | Append a timestamped note under a topic, optionally mirrored into `sources/`. |
| `search_context_topics` | Search `context.md` and archived `topics/` files. |
| `log_agent_outcome` | Append a structured agent outcome tagged with `session_id`. |
| `compact_topic` | Archive an old topic body and replace it with a summary. |
| `propose_context_patch` | Submit a full proposed `context.md` body and store a reviewable diff. |
| `list_pending_patches` | List pending patches and clean up expired ones. |
| `reject_context_patch` | Reject a pending patch. |
| `apply_context_patch` | Apply a pending patch to `context.md`. |
| `undo_context_patch` | Restore the latest `context.md` backup. |

## Legacy compatibility

The server also ships the original `agent-loop-mcp` workflow so existing clients can migrate without breaking.

| Tool | Purpose |
|------|---------|
| `init_loop` | Start a legacy loop session. |
| `log_step` | Append a step to active context and enforce self-healing on failures. |
| `compact_memory` | Summarize the active context into compacted history. |
| `report_blocker` | Mark a loop session as blocked. |
| `resume_loop` | Resume a blocked loop with human input. |
| `get_tool_suggestions` | Return fallback guidance when an agent is stuck. |

Legacy resource:

| Resource | Purpose |
|----------|---------|
| `loop://{session_id}` | Read the raw markdown state of a legacy loop session. |

Context resource:

| Resource | Purpose |
|----------|---------|
| `contextengine://{project}/context` | Read the markdown state of a project context. |

## Recommended workflow

1. Call `init_context` once per project.
2. Start each session with `read_context`.
3. Use `append_capture` or `log_agent_outcome` for append-only facts.
4. Use `propose_context_patch` for broader edits that should be reviewed.
5. Use `list_pending_patches`, then `apply_context_patch` or `reject_context_patch` on explicit approval.
6. Use `compact_topic` when sections become too large.

## Product brief

See [docs/team-project-memory-v1.md](docs/team-project-memory-v1.md) for the concise product brief, target user, core flow, MVP scope, non-goals, and validation criteria.

## Sync modes

### Git

Set:

```json
{
  "sync": {
    "mode": "git",
    "repo": "git@github.com:you/context.git",
    "branch": "main",
    "autoPush": true
  }
}
```

Behavior:

- Initializes a git repo under the context root if needed.
- Sets a local sync identity if none is configured.
- Stages and commits changed files.
- Pushes to the configured branch.

### Google Drive

Set:

```json
{
  "sync": {
    "mode": "gdrive",
    "gdriveFolderId": "your-folder-id",
    "gdriveCredentials": "~/.contextengine/.gdrive-credentials.json",
    "autoPush": true
  }
}
```

Behavior:

- Uploads each `projects/<project>/context.md` to the configured Drive folder as `<project>-context.md`.
- Updates existing files in place when names match.
- Run `npm run smoke:gdrive` with real `CONTEXT_ENGINE_GDRIVE_FOLDER_ID` and `CONTEXT_ENGINE_GDRIVE_CREDENTIALS` to validate a live upload and clean up the smoke file.

## Onboarding checklist

- Install the server or configure `npx`.
- Create `~/.contextengine.json` or set the relevant env vars.
- Decide whether sync should be `none`, `git`, or `gdrive`.
- Run `init_context` for the first project.
- Confirm `read_context` returns the created document.
- If you rely on review gates, use `propose_context_patch` instead of broad direct rewrites.

## Development

```bash
npm install
npm run lint
npm test
npm run build
npm run smoke:mcp
npm run test:integration
npm run smoke:protocol
npm run smoke:package
npm run verify
npm publish --dry-run --access public

# Optional, requires live Google Drive credentials
npm run smoke:gdrive
```

## Current verification

This list describes local verification for a beta candidate. It is not a full
public-release claim by itself: production Drive support still needs a live
`npm run smoke:gdrive` pass with real credentials, and full public release
readiness still depends on the host, mobile, and PMF field gates in
`docs/release-gate.md`.

- Build: `npm run build`
- Test suite: `npm test`
- MCP stdio smoke: `npm run smoke:mcp`
- MCP integration and concurrency subset: `npm run test:integration`
- Raw MCP protocol smoke against the built server: `npm run smoke:protocol`
- Packed npm artifact smoke after `npm pack` + install: `npm run smoke:package`
- Full local validation pipeline: `npm run verify`
- Git sync: covered by an automated local bare-remote test
- Google Drive sync: create/update behavior is covered by automated tests; production Drive support should only be claimed after `npm run smoke:gdrive` passes with real `CONTEXT_ENGINE_GDRIVE_FOLDER_ID` and `CONTEXT_ENGINE_GDRIVE_CREDENTIALS`

## Further reading

See the [local handoff guide](docs/personal-context-memory.md) for troubleshooting and decision review.
