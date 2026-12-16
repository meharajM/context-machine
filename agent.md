# Context Machine — Context Machine Memory implementation instructions

Use this guide when implementing or verifying Context Machine Memory. Read [repository guidance](AGENTS.md) and the relevant sections of [plan.md](plan.md). The plan defines product behavior and acceptance criteria. This guide assigns execution and verification work.

| Assignment | Read in plan.md |
|---|---|
| Lead | Sections 1–6, especially milestone gates |
| Core workers | Sections 2–4 and the rendering budgets in section 5 |
| Client and setup workers | Sections 4–5 and milestones 2–3 |
| Reviewers | Section 1 scenario, relevant constraints and section 6 gates |

**Lead agent instructions** — use multiple subagents to deliver milestones 1–3 in this checkout. Establish contracts, dispatch independent assignments together, integrate, repair and verify without waiting for a new prompt between waves. Milestone 4 requires actual personal use. Leave its counts pending until observed.

This orchestration applies only while building Context Machine Memory. Daily checkpoints and resumes never spawn these workers. Give each worker only its assignment, relevant active sections and shared contracts. Exclude the historical roadmap and unrelated chat history. With four slots run one lead and three workers. Adapt to available capacity and assign the next ready task when a slot opens.

## Step 0 — Lead establishes the contract

1. Inspect repository guidance and current changes. Record baseline failures in isolated configuration. Preserve user edits. The lead alone edits package metadata, lockfiles, build configuration, shared test setup, smoke scripts, canonical skill, plan and shared contracts.
2. Preserve the existing two-process test in src/__tests__/context-memory-roundtrip.test.ts. Reproduce the five review findings with focused tests, then extend the round trip with the decision reversal in [plan.md section 1](plan.md#decision-handoff-to-prove-first). Verify each failure before implementing its fix.
3. Agree on the existing v2 compatibility fixture, scoped observation IDs, decision status transitions, review trust boundary, revision and retry semantics, redacted results, CLI stdin/stdout and hook envelopes. Start with the types in store.ts and the validators in service.ts. Extract shared types only when needed. Share one sanitized example and expected brief.
4. Assign one writer per file. Each worker owns its role-prefixed tests under src/__tests__/context-memory-ROLE*.test.ts and fixtures under src/__tests__/fixtures/context-memory/ROLE/. Use separate temporary homes, CONTEXT_MEMORY_HOME, client configs and disposable repos. Only intentional concurrency tests share a database. Only the lead writes shared build output or runs repository-wide checks.

## Step 0A — Assign implementation skills and Google Research Harness²

The lead owns the Harness² evaluation lane throughout milestones 1–3. Start it alongside implementation when a stable baseline exists. Keep it outside the shipped Context Machine Memory runtime and daily agent sessions. Use the installed google-harness2 skill and local Codex adapter. No extra plugin installation is planned.

| When | Owner and tools | Concrete use |
|---|---|---|
| Before dispatch | Lead — subagent-driven-development, Caveman and Ponytail | Issue small assignments with tests, ownership and acceptance criteria. Keep handoffs short and review scope before code quality. |
| Wave 1 | Implementers — tdd | Reproduce each failure, implement the smallest fix and rerun focused tests. Record a baseline for the CLI handoff scenario. |
| Wave 2 | Adapter owners — Context7 MCP and native client probes | Resolve the relevant library and query its current hook documentation once per client. Share a capability summary. Confirm payloads against installed versions. |
| Wave 2 | Lead — skill-creator and repository skill validator | Draft one on-demand context-memory skill. Test trigger and non-trigger prompts, duplicate injection and fallback. Check the validator's scope before using it. Keep the team skill bundle unchanged. |
| Wave 3 | Reviewers — independent Vitest, package smoke tests and Harness² evidence | Reproduce improvements against held-out fixtures. Distinguish actual client behavior from synthetic replay and model judgments. |

Discover current availability in the implementation session. Load only the skills needed for each assignment. Never copy an entire plugin catalog, credentials or local skill tree into worker prompts or Harness² tasks.

### Harness² loop during implementation

1. **Prepare at step 0.** Read `~/.agents/skills/google-harness2/SKILL.md` and inspect Git status. Check the installed Harness² environment, local-project adapter and scoped Codex executable under ~/.local/share. Use the skill's current invocation sequence and the user's selected model. Record versions and task IDs. If unavailable, continue deterministic tests and report the missing evaluation separately.
2. **Baseline at gate 1.** Freeze a sanitized copy of the intended implementation files and synthetic fixtures in an external task directory. Record the file manifest and hashes so later edits cannot change the comparison. Preserve unrelated local changes in place. Use task.md for one objective, task.toml for the check and timeout, and files/ for the baseline. Exclude real sessions, private Git metadata, .env files, tokens, personal paths and unrelated artifacts. Keep held-out cases outside the solver snapshot.
3. **Improve during wave 2.** Evaluate whether a bounded brief preserves a corrected decision, reason, rejected approach, unresolved question, failed check, changed-file warning and next action. Fail a candidate that revives a superseded choice or invents approval. Compare with the unchanged baseline. If a real trigger failure is observed, run a separate task on the minimal skill or hook selection rule. Change one variable per comparison. The lead launches the external process while workers continue in their assigned files. No nested worker orchestration.
4. **Run a bounded pass.** Follow the skill's preflight → local solve/improve → judge → report sequence using the cx substrate, one task, one worker and one sample initially. Use a unique external runs directory and ephemeral private CODEX_HOME with existing authorization and restricted permissions. Keep credentials outside tasks and logs. Clean up the private home on exit. Local orchestration may use a hosted Codex model. Send only sanitized inputs. Run another pass only for a specific reproducible failure, with at most one retry per task by default.
5. **Review at wave 3.** Require improvement.patch and summary.md for patch tasks. Check applicability against the clean task index with `git apply --check --cached improvement.patch`. This only proves applicability. Review the diff and judge rationale, then test the candidate in a disposable copy against the same baseline cases and independent held-out cases. Never apply patches automatically. Keep generated instructions, skills, hooks and harness edits external unless explicitly adopted. Route accepted product changes through the assigned file owner and recheck against the current checkout.
6. **Decide and report.** Reject any loss of required facts, cross-task disclosure, unsafe action, duplicate injection or regression on unrelated prompts. Compare delivered text size, actual token usage where available, latency and correctness on identical inputs. Prefer the simpler baseline if no measurable gain. Record baseline and candidate results, tests actually run, decision, limitations and sanitized report location. A judge score cannot replace npm run verify, real client handoffs or the personal trial.

**Held-out checks** — change the goal and filenames, swap clients, introduce two active tasks, modify a checkpointed file, simulate interruption and submit an unrelated prompt containing the word “continue”. Verify the correct next action, appropriate chooser or silence for each. Treat a single Harness² pass as exploratory evidence only.

## Wave 1 — Core implementation in parallel

Module paths are relative to src/context-memory/. Workers implement and run focused tests alongside their code. Use contract fixtures while dependencies are under construction. The lead integrates real modules before accepting results.

| Owner | Exclusive files | Deliverable and proof |
|---|---|---|
| store | store.ts | Migrate v2 safely. Persist scoped observations, decision history and review receipts. Test atomic acknowledgement, competing corrections, retry, rollback, retention and deletion. |
| workspace | workspace.ts, redact.ts | Enrollment, identity, sync-root exclusion, Git fingerprints and sanitization. Test clones, worktrees, symlinks, secrets and drift. |
| service | service.ts, brief.ts | Validate proposals and evidence, resolve corrections and preserve legacy notes. Test disputed decisions, stale checks, safe truncation and untrusted text. |
| Lead | cli.ts and shared files | Integrate binding-only lookup, preview and trusted review. Test the packaged binary in separate processes. Verify agents cannot self-approve. |

**Gate 1** — pass the compiled round trip, competing-writer test, isolation checks and manual CLI handoff before integrating hooks. Early finishers may prepare isolated capability probes and test cases.

## Wave 2 — Client integration in parallel

The lead owns hooks.ts, normalized dispatch, delivery suppression and recovery through the store contract. Integrate events incrementally while the following workers proceed together.

| Owner | Exclusive files | Deliverable and proof |
|---|---|---|
| codex and opencode | adapters/codex.ts, ../../integrations/opencode/context-memory.js | Prove the first handoff pair. Check sanitized goals, separate test targets, receipt handling and duplicate delivery. Probe Codex Desktop separately. |
| copilot and claude | adapters/copilot.ts, adapters/claude.ts | Exercise Copilot CLI and VS Code independently. Verify parent identity, binding-only lookup and safe resume before edits. Record Claude Code capabilities and any fallback. |
| setup | setup.ts, doctor.ts, copilot-setup.ts, opencode-setup.ts | Check enrollment, wiring, storage, observed events and actual saves separately. Test upgrades, dry-run, uninstall and preservation of edits. |

Adapters translate payloads and provide configuration descriptors. Setup consumes those contracts. Each adapter owner supplies sanitized observed fixtures and flags unobserved behavior. The lead integrates one canonical skill and the short instruction where needed. Keep real user settings untouched. Add optional MCP only if measured CLI behavior warrants it.

**Gate 2** — run the scenario in section 1 of plan.md in both directions with the integrated binary. Include a fresh and an active session, ambiguous tasks, an unrelated prompt and a forced exit. Separate real-client evidence from fixture replay. If a host cannot be exercised, complete independent checks and identify the exact unverified path.

## Wave 3 — Independent verification and repair

Use fresh reviewers where available. Otherwise rotate assignments so nobody is the sole verifier of their own work. Freeze the candidate while reviewers run concurrently. Reviewers may add regression tests under their own prefixes. Production fixes stay with original owners.

| Reviewer | Independent checks |
|---|---|
| continuity | Both transfer directions, kill and restart, compaction, stale branches, competing sessions and out-of-order retries. Verify the next action against actual files. |
| privacy | Seed synthetic secret markers. Inspect DB, WAL, logs, output, legacy roots and fake sync destinations. Exercise hostile stored text, wrong workspace and path escapes. |
| overhead | Measure silent turns, brief size, duplicate delivery and hook latency. Test clean package install, setup twice, doctor, uninstall and fallbacks. Separate estimates from observed host usage. |

Meanwhile the lead checks milestones 1–3 and legacy MCP compatibility. Collect reproducible failures with expected and observed results. Return failures to original owners with failing tests. Batch unrelated repairs in parallel and have reviewers rerun affected checks on the integrated revision. Repeat until green or a concrete external blocker remains.

## Coordination and final evidence

- Send contract conflicts to the lead before editing shared interfaces. Continue independent tests while waiting. No nested delegation, reverting others' edits, global installs, publishing, pushing or editing live memory.
- Keep worker reports short — files changed, commands, test counts, evidence, blockers and contract deviations. Redact failure excerpts. Reuse the same workers for repairs where possible.
- The lead runs npm run verify on the final integrated state in isolation, plus any Context Machine Memory checks outside that script. Exercise the packaged binary from a clean temporary installation, run git diff --check and inspect all changes including new files. Repeat verification after any further code change.
- Mark milestone boxes only with evidence. Report client versions, real versus simulated results, token and latency measurements, remaining limitations and how to begin the personal trial. Any privacy or cross-task isolation failure blocks sign-off. Simulations cannot satisfy milestone 4.
