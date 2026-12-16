# Contributing to Context Machine

Use Node.js 24 and Git on macOS or Linux for the full project. Run `npm ci` followed by `npm run verify` from the repository root. Run `npm run build:cli` for the standalone installer. Use a disposable Git project with a private `CONTEXT_MEMORY_HOME` outside the checkout for handoff experiments.

## Release packages

The site publishes a tested CLI tarball on every relevant change to `main`. When changing the CLI version, update the download URL in the README, site and setup guide together. The npm packages and MCP Registry entry require separate publishing credentials.

From the repository root, after reviewing the version numbers and running verification:

```sh
npm login
npm whoami
npm publish ./packages/context-machine-cli --access public
npm publish --access public
mcp-publisher validate server.json
mcp-publisher login github
mcp-publisher publish server.json
```

Publish the MCP entry only after the matching npm version is visible. Verify both packages with `npm view` and the registry entry in the [MCP Registry](https://registry.modelcontextprotocol.io/). Never commit credentials. See the [MCP publishing guide](https://modelcontextprotocol.io/registry/quickstart) for ownership requirements.

- **Personal memory** lives in [src/context-memory](src/context-memory). Include a regression case for behavior changes, especially cross-project isolation, stale evidence and conflicting rules.
- **Team skills** live in [skills](skills). Keep the four team skills in the [npm package](packages/team-project-memory-skill/skills) and [Codex plugin](plugins/team-project-memory/skills) identical. Run `python3 scripts/validate-agent-skills.py`.
- **MCP** has a [server reference](docs/contextengine-mcp.md). Keep the npm package and registry manifest versions in sync for releases.
- **Website** files live in [site](site). Preview with `python3 -m http.server 8080 --directory site`. Use relative links for project Pages hosting and update the sitemap for new HTML pages.

Describe the user problem, your change and how you checked it in the pull request. Distinguish live agent runs from simulated hooks. Sanitize examples and omit local installation files, private memory, secrets and chat transcripts.
