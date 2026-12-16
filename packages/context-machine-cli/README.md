# Context Machine

Save a coding checkpoint in Codex and continue in OpenCode across Git worktrees. [Install from source](https://meharajm.github.io/context-machine/#install) using Git and Node.js 24+ on macOS or Linux.

The following commands apply once the standalone CLI is published to npm. Run them at the root of your Git project.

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
