# Context Machine

Run from the root of your Git project with Node.js 24 or newer on macOS or Linux.

```sh
npx @mhrj/context-machine
```

The wizard detects Codex, Claude Code, OpenCode and Copilot, including VS Code Copilot. Press Enter to set up the detected agents or select numbers. Review the installed hooks and approve project trust in each agent.

```sh
npx @mhrj/context-machine setup --yes
npx @mhrj/context-machine doctor --client codex
npx @mhrj/context-machine uninstall --client codex
```

Run setup in each worktree that needs hooks. Project memory is stored in `~/.context-machine-memory`; the CLI runtime is installed in `~/.context-machine-cli` so hooks remain available after npm cache cleanup. An agent may send retrieved context to its model provider.
