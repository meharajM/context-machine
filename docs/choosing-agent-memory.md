# Choosing memory for an AI coding workflow

A useful first question is what you want back after a session ends. A developer returning to a failing test needs different information from an application retrieving a user preference.

| What you need | Project to explore | How it fits |
| --- | --- | --- |
| Resume one Git task across local coding agents | [Context Machine](../README.md) | Save the decision, evidence, open question and next action. Resume from a different branch or worktree on the same machine. |
| Capture and summarize coding sessions automatically | [Claude-Mem](https://github.com/thedotmack/claude-mem#readme) | Compresses session activity and brings relevant context into future sessions. |
| Keep large tool outputs out of a coding agent’s context window | [Context Mode](https://github.com/mksglu/context-mode#readme) | Uses sandboxing and local indexing to search tool output. |
| Add persistent memory to an application | [Mem0](https://github.com/mem0ai/mem0#readme) | Provides a memory layer with library and service options for agents and apps. |
| Track changing relationships and facts | [Graphiti](https://github.com/getzep/graphiti#readme) | Models knowledge as a graph with time and provenance. |
| Store entities, relationships and observations over MCP | [MCP reference memory server](https://github.com/modelcontextprotocol/servers/tree/main/src/memory) | Exposes knowledge graph operations to MCP clients. |
| Give coding agents a consistent development process | [Superpowers](https://github.com/obra/superpowers#readme) | Packages development workflows as skills across coding platforms. |

## When to use Context Machine

Use the [local CLI](../README.md#install-local-memory) if you switch between coding agents on one machine and want the next agent to know why you chose a fix and which check to run. Save a milestone, then preview the task in the second checkout. A saved test result can be stale, so check the current files.

If the next person needs a reusable fix, use the [team skills](../TEAM_MEMORY_SKILLS.md) to draft a separate, reviewed note. If an MCP client needs to edit project documents, use the [ContextEngine server](contextengine-mcp.md).

The personal CLI does not synchronize between machines or continuously read every conversation. Agents and their permissions determine what gets saved. This comparison describes the projects’ documented workflows. It does not measure performance or token savings.
