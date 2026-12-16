# Team Project Memory for AI coding agents

Search past debugging work before repeating it. These four Agent Skills help developers keep reusable project decisions and verified fixes in a shared knowledge base. The all-in-one Context Machine setup installs them alongside personal handoff hooks and ContextEngine MCP for each selected agent.

## Install all Context Machine components

Run this from the Git project and select the agents to configure:

```sh
npx --yes @mhrj/context-machine setup
```

This installs agent skill files and MCP configuration in the worktree. Personal checkpoints and ContextEngine notes remain in separate locations. Neither is automatically published.

## Install only the skills

Use the Skills CLI when you only want these team workflows:

| Skill | Example request |
| --- | --- |
| [team-project-memory](https://github.com/meharajM/context-machine/tree/main/skills/team-project-memory) | “Which project memory workflow applies here?” |
| [team-memory-search](https://github.com/meharajM/context-machine/tree/main/skills/team-memory-search) | “Have we fixed this database timeout before?” |
| [team-memory-capture](https://github.com/meharajM/context-machine/tree/main/skills/team-memory-capture) | “Draft a reusable note about the verified fix.” |
| [team-memory-maintenance](https://github.com/meharajM/context-machine/tree/main/skills/team-memory-maintenance) | “Find duplicate or contradictory notes.” |

## Install with the Skills CLI

```sh
npx skills add meharajM/context-machine --skill team-project-memory team-memory-search team-memory-capture team-memory-maintenance
```

Select your agents when prompted. For read-only search in Codex, use `npx skills add meharajM/context-machine --skill team-memory-search --agent codex`.

## Install the Codex plugin

```sh
codex plugin marketplace add meharajM/context-machine --ref main
codex plugin add team-project-memory@context-machine-team
```

Start a new chat after installation. Ask the maintenance skill to define the shared location and review policy before publishing. Shared notes can be versioned in Git. Personal SQLite checkpoints stay separate.

[Browse skills](https://skills.sh/meharajM/context-machine) · [Personal handoff setup](https://meharajm.github.io/context-machine/#install) · [Source and license](https://github.com/meharajM/context-machine)
