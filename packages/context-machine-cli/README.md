# Context Machine

Save a coding checkpoint in Codex and continue in OpenCode across Git worktrees. Requires Git, npm and Node.js 24+ on macOS or Linux.

Run this once from any folder. Setup configures your user account for all projects.

```sh
npx --yes @mhrj/context-machine setup
```

The wizard detects Codex, Claude Code, OpenCode and Copilot, including VS Code Copilot. Press Enter to set up detected agents or select numbers. Setup installs user hooks, skills, agents and MCP configuration. Review and trust hooks when your agent asks, then start a new session.

```sh
npx --yes @mhrj/context-machine doctor --client codex
npx --yes @mhrj/context-machine uninstall --client codex
```

Start a new agent session in the configured project and type `contextualize` or `continue`. The agent retrieves saved work for that project and asks which task to resume if several exist. If no work was saved, it asks what to continue. You can also invoke `$context-machine-memory` explicitly in Codex.

Codex, Claude Code and Copilot are instructed to delegate memory work to the named helper when subagents are available. The helper reads shared notes through ContextEngine MCP when available and uses the CLI for private checkpoints or as a shared notes fallback. Host permissions and model behavior can affect delegation. Restart the host after setup and review its hook trust prompts.

Open a project and say `contextualize` or `continue`. Global hooks identify the project from its Git remote or local repository identity and retrieve saved tasks across sessions and agents. With no saved task, the agent checks shared notes and asks what to continue. The agent records concise checkpoints at milestones. Personal checkpoints are stored in `~/.context-machine-memory`; ContextEngine notes use `~/.contextengine` by default. The CLI runtime is installed in `~/.context-machine-cli` so hooks remain available after npm cache cleanup. An agent may send retrieved context to its model provider. Memory stays on this machine.

OpenCode also recognizes `context resume`. Its background helper checks shared notes through ContextEngine MCP and uses the local CLI for private task checkpoints. If MCP is unavailable, the helper can read shared notes through the CLI. Restart OpenCode after setup so it loads the updated plugin and MCP configuration.

Existing project installations can be removed with `npx --yes @mhrj/context-machine uninstall --client codex --project` from that project. Repeat for each previously configured client to avoid duplicate hooks. Stored tasks are retained.

The installer uses the `@mhrj/contextengine-mcp` and `@mhrj/team-project-memory-skill` packages. They remain available separately if you only want the MCP server or skills.
