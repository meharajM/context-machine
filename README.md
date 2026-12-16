# Context Machine · Local memory for AI coding agents

**Start a task in Codex. Pick it up in OpenCode.** Context Machine saves the goal, decisions, test results and next step in a local SQLite database. Open another agent in the same Git project and say **“Continue where I left off.”**

[GitHub Pages website](https://meharajm.github.io/context-machine/) · [Quickstart](#install-local-memory) · [Agent guide](site/agents.md) · [Team skills](TEAM_MEMORY_SKILLS.md) · [MCP server](docs/contextengine-mcp.md) · [MIT](LICENSE)

![One coding agent saves a checkpoint to private storage and another retrieves the checklist.](docs/images/context-machine-workflow.png)

## What does the next agent see?

Imagine a retry bug. You fixed duplicate deliveries on a feature branch, then switched agents before running the last test. A checkpoint can give the new agent this brief.

> **Goal** — Prevent duplicate deliveries.<br>
> **Decision** — Deduplicate by operation ID. Timestamps collided in the retry test.<br>
> **Last check** — The retry test failed before the latest edit.<br>
> **Next** — Inspect the change and rerun the retry test.<br>
> **Saved from** — Branch `fix/retries`, worktree `api-retry`.

The agent can compare that brief with the current files. If several tasks are open, choose one. A checkpoint contains selected progress, so ask your agent to save before switching if you need a reliable handoff.

## Install local memory

Use Git, npm and Node.js 24+ on macOS or Linux. Run this from inside the Git project where you want memory; setup finds the repository root from subfolders. If this is a new project, run `git init` first. Do not run setup from the installed npm package directory.

```sh
npx --yes @mhrj/context-machine setup
```

Press Enter to configure detected agents, or select numbers. Review the project hooks and approve them in your agent. Setup writes integration files in the current worktree. They may appear in Git status. Repeat setup in each worktree that needs hooks.

This one command installs the three parts together for each selected agent: personal checkpoint hooks, the ContextEngine MCP server configuration, and the team memory skills. Personal checkpoints remain in `~/.context-machine-memory`; ContextEngine project notes use their separate `~/.contextengine` store by default. Skills provide workflows and do not publish either store automatically.

The CLI is published on [npm](https://www.npmjs.com/package/@mhrj/context-machine). The [MCP server](https://www.npmjs.com/package/@mhrj/contextengine-mcp) and [team skills](https://www.npmjs.com/package/@mhrj/team-project-memory-skill) remain separately usable. For development, see [contributing](CONTRIBUTING.md).

### Try a handoff

1. In Codex, ask **“Save a checkpoint with what changed, what failed and what to do next.”** If the CLI sandbox needs storage access, start it with `codex --add-dir "$HOME/.context-machine-memory"`.
2. Define the helper in the next section and run `run_context_machine list` to check that a task was saved.
3. Open OpenCode in this project and say **“Continue where I left off.”** Confirm the agent checks the files before continuing.

| Integration | Setup name | What has been verified |
| --- | --- | --- |
| Codex CLI | `codex` | Live save, native hooks and fresh session resume |
| OpenCode | `opencode` | Live skill invocation and round trip with Codex |
| Claude Code | `claude` | Setup and hook output. Authentication blocked the live handoff |
| GitHub Copilot CLI and VS Code Copilot | `copilot` | Hook and skill checks. Automatic handoff remains unverified |

[Setup, troubleshooting and trial evidence](docs/personal-context-memory.md) · [Compare memory tools](docs/choosing-agent-memory.md)

## Inspect or remove an integration

From the project root, define this helper in your terminal. Replace `TASK_ID` with an ID from `list`.

```sh
run_context_machine() { npx --yes @mhrj/context-machine "$@"; }
run_context_machine doctor --client codex
run_context_machine list
run_context_machine preview TASK_ID
run_context_machine resume TASK_ID
run_context_machine rules
run_context_machine review TASK_ID
run_context_machine uninstall --client codex
```

`doctor` checks installed files. `preview` reads a brief without selecting a task. Uninstall removes the integration and preserves checkpoints.

## Where does memory live?

- **Private by default.** Checkpoints stay outside the repository in `~/.context-machine-memory/memory.sqlite`. No separate memory service or account is required. Hosted agents may send retrieved text to their providers. Keep secrets out of checkpoints.
- **Shared across local worktrees.** A normalized Git `origin` identifies the project across branches, worktrees and matching clones. With no usable remote, Context Machine uses the Git common directory. The source branch and worktree stay visible.
- **Conflicts stay visible.** When instructions with the same topic overlap and disagree, review them in your terminal. Override supersedes the listed rules across their full scope. Keep both preserves both choices and their sources. Detection depends on the agent using a consistent topic.

## Which part should I install?

| I want to… | Start here |
| --- | --- |
| Continue a coding task in another agent on this machine | [Local handoff CLI](#install-local-memory) |
| Share reviewed fixes and decisions with teammates | [Four Agent Skills and the Codex plugin](TEAM_MEMORY_SKILLS.md) |
| Read, search and patch Markdown project notes over the Model Context Protocol | [ContextEngine MCP](docs/contextengine-mcp.md) |

The one-command setup installs all three components for selected agents. Install the [team skills](TEAM_MEMORY_SKILLS.md) or [MCP server](docs/contextengine-mcp.md) separately only when you want that component on its own. Neither automatically publishes your personal checkpoints.

## Contribute

[Report a reproducible handoff issue](https://github.com/meharajM/context-machine/issues/new) with your OS, Node version, agent version and sanitized steps. Leave out transcripts, credentials and private project paths. See [contributing](CONTRIBUTING.md) for the development workflow.
