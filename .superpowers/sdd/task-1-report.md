# Task 1 Report: Voice-to-Project Memory Repositioning

Date: 2026-08-23

Primary content commit: `74bd64f4f79b25525e1940f258c1a35f1f5a948f`

Follow-up fix commit: `24148753af5746bd6cabc5d98b60fcb3e3f6649b`

Compatibility fix commit: `52b1ef6b0ee4e6e59cbfd6f3f0b669db84c94fe6`

## Summary

Reframed the public copy so the repository consistently reads as a voice-to-project-memory product for AI builders, while keeping the current implementation boundary explicit.

The repo now says:

- the product captures a spoken thought, turns it into structured project context, and lets AI coding agents retrieve or act on it later;
- text capture/storage and the ContextEngine MCP server are available now;
- recorder, audio storage/upload, transcription, and mobile UI are future client work;
- automatic voice capture and working iOS integration are not promised.

## Files Changed

Public copy and metadata:

- `README.md`
- `package.json`
- `server.json`
- `TEAM_MEMORY_SKILLS.md`
- `docs/team-project-memory-v1.md`
- `docs/team-project-memory-skill-pack.md`
- `packages/team-project-memory-skill/README.md`
- `packages/team-project-memory-skill/package.json`
- `plugins/team-project-memory/.codex-plugin/plugin.json`

Skill-facing copy:

- `skills/contextengine/SKILL.md`
- `skills/team-project-memory/SKILL.md`
- `skills/team-project-memory/agents/openai.yaml`
- `skills/team-memory-search/SKILL.md`
- `skills/team-memory-search/agents/openai.yaml`
- `skills/team-memory-capture/SKILL.md`
- `skills/team-memory-capture/agents/openai.yaml`
- `skills/team-memory-maintenance/SKILL.md`
- `skills/team-memory-maintenance/agents/openai.yaml`

Mirrored skill copies kept identical for published package/plugin surfaces:

- `packages/team-project-memory-skill/skills/team-project-memory/*`
- `packages/team-project-memory-skill/skills/team-memory-search/*`
- `packages/team-project-memory-skill/skills/team-memory-capture/*`
- `packages/team-project-memory-skill/skills/team-memory-maintenance/*`
- `plugins/team-project-memory/skills/team-project-memory/*`
- `plugins/team-project-memory/skills/team-memory-search/*`
- `plugins/team-project-memory/skills/team-memory-capture/*`
- `plugins/team-project-memory/skills/team-memory-maintenance/*`

## Validation

Ran the repo’s existing checks that are relevant to this docs/metadata change:

- `npm run lint`
- `python3 scripts/validate-agent-skills.py`
- `git diff --check`

Results:

- `npm run lint` passed.
- `python3 scripts/validate-agent-skills.py` passed after resyncing the canonical skill tree into the package and plugin mirrors.
- `git diff --check` passed.

No source code was changed, so I did not run the full test suite.

## Follow-up Fix

The reviewer note was addressed by updating only `plugins/team-project-memory/.codex-plugin/plugin.json` so the published plugin metadata now leads with voice-to-project-memory for AI builders and explicitly states audio upload/storage, transcription, and mobile UI are future client work.

Checks for the follow-up fix:

- `python3 scripts/validate-agent-skills.py`
- `git diff --check`

Both passed.

## Compatibility Fix

The published plugin machine-readable name was restored to `team-project-memory` so existing install commands remain compatible. The human-facing `interface.displayName` now reads `Voice-to-Project Memory`.

Checks for the compatibility fix:

- `python3 scripts/validate-agent-skills.py`
- `git diff --check`

Both passed.

## Notes

- The mirrored skill trees had to be resynced once after the canonical `skills/team-project-memory/SKILL.md` edit; the validator caught that drift and it was fixed before commit.
- Two unrelated untracked files were left untouched and uncommitted: `publish-open-agent-skills.sh` and `resubmit-skills-index.sh`.

## Concerns

- The repo still contains older market-research and PMF docs that use the previous team-memory framing. I did not rewrite them because the task was scoped to the public-facing copy, package/server metadata, and skill-facing copy.
- The repo still does not implement recorder, audio handling, transcription, or mobile UI. The updated copy states those are future client-side work and does not imply they are shipped.
