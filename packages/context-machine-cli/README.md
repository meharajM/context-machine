# Context Machine

Save a coding checkpoint in Codex and continue in OpenCode across Git worktrees. Requires Git, npm and Node.js 24+ on macOS or Linux.

Run from your Git project.

```sh
npx --yes @mhrj/context-machine setup
```

The wizard detects Codex, Claude Code, OpenCode and Copilot, including VS Code Copilot. Press Enter to set up the detected agents or select numbers. For each selected agent, setup installs personal checkpoint hooks, the ContextEngine MCP server configuration, and the team memory skills. Review the installed hooks and approve project trust in each agent.

```sh
npx --yes @mhrj/context-machine doctor --client codex
npx --yes @mhrj/context-machine uninstall --client codex
```

Run setup in each worktree that needs hooks. Personal checkpoints are stored in `~/.context-machine-memory`; ContextEngine notes use `~/.contextengine` by default. The CLI runtime is installed in `~/.context-machine-cli` so hooks remain available after npm cache cleanup. Setup writes agent configuration and skill files in the project worktree; review these in Git status. An agent may send retrieved context to its model provider.

The installer uses the `@mhrj/contextengine-mcp` and `@mhrj/team-project-memory-skill` packages. They remain available separately if you only want the MCP server or skills.
