# Context Machine Memory review

16 December 2026 · Personal, local, cross-agent continuity · Working tree review

**Keep the existing SQLite core. Make each handoff trustworthy before automating interpretation.** The best use case is switching tools in the same Git worktree while a problem is still unresolved. The next agent needs the constraint that changed the solution, the last failing check, what was tried, and the next useful action. File history alone cannot explain any of those reliably.

This review covers the personal memory path, its relationship to the existing MCP and team features, project wiring and packaging. The proposals below are not installed features. Source references are relative to the [project root](../).

## 1. What a user can do

### Set up one project today

Set CONTEXT_MACHINE_ROOT to the source checkout. Use Node 24, the version tested here. Build the source checkout once with dependencies installed. The personal CLI is absent from this shell's PATH. The following uses the compiled entry point from any target Git worktree. Start with the two hosts for which a real round trip was observed. The commands are examples for a new project. This checkout already has generated wiring.

```sh
(cd "$CONTEXT_MACHINE_ROOT" && npm run build)
memory_cli="$CONTEXT_MACHINE_ROOT/build/context-memory/cli.js"
cd "$(git rev-parse --show-toplevel)"
node "$memory_cli" enroll
node "$memory_cli" setup --client codex --dry-run
node "$memory_cli" setup --client opencode --dry-run
```

Review the proposed files before running the next block. Open a fresh trusted session after installation. Give the agent access only to the private memory directory it needs. Use the same memory home in each process.

```sh
for client in codex opencode
do
  node "$memory_cli" setup --client "$client"
  node "$memory_cli" doctor --client "$client"
done
node "$memory_cli" list
```

Each additional worktree needs enrollment. A different branch, a different checkout, and a detached commit can each change which task is visible. Local storage does not guarantee offline inference. A hosted coding agent can send its received brief or helper prompt to its provider. Keep sensitive work out of automatic OpenCode capture until the prompt and path issues below are fixed.

### What to say during a handoff

1. In Codex, ask “Fix duplicate retry delivery. Keep the existing dependencies.” At a meaningful stop ask “Save progress. We chose operation IDs because timestamps collide. The retry test still fails. Next, reproduce the duplicate callback.” Ask for a task ID and revision.
2. Check the saved revision with `node "$memory_cli" list`. If a checkpoint never landed, the next agent cannot know the decision. A file recovery record alone only identifies an edit.
3. Open OpenCode in the same worktree and branch. Say “Continue where we left off.” Verify the goal and next action before allowing edits. Select explicitly when several tasks are open. After the fix, save the exact test target and result, then resume in Codex.
4. Use `node "$memory_cli" resume TASK_ID` for a manual inspection when needed. It binds the manual CLI identity, not the active chat. The live helper needs the parent's client and session identifiers. Finish retains history. Uninstall removes owned wiring. Forget deletes the task and associated rows and requires confirmation.

**Where this pays off.** A switch caused by a quota, an interrupted debugging session, or a second agent verifying a fix. A one-off question should cost no extra model turn and create no task. For unrelated repositories or a different worktree, explicit transfer would need a separate design.

### Installation and trust gaps

- **A false green status is reproducible.** In a clean Git directory, all four installers ran before enrollment. All four doctors then returned true while `list` failed. A negative doctor also exited with code 0. [CLI lines 47–89](../src/context-memory/cli.ts#L47) handles setup from the process directory before checking enrollment. [Doctor](../src/context-memory/doctor.ts) compares files. Resolve the worktree root, require enrollment for installation or offer it explicitly, and return a nonzero status on failed checks. Show separate states for files installed, writable store, hook observed, and checkpoint committed. Show unknown until a real host supplies evidence. A synthetic probe should be labeled separately.
- **The packaged experience needs an entry point.** The [README](../README.md#L307) sends personal users to a guide absent from the tarball. [Package metadata](../package.json#L96) permits Node 18, while [built-in SQLite](https://nodejs.org/api/sqlite.html) first appeared in 22.5 and became available without the flag in 22.13 on that line. Add a clear runtime check for the personal binary, preserve legacy MCP compatibility, ship the guide and run the packed CLI test in CI.
- **Upgrades can break wiring.** Generated commands contain absolute paths to a versioned Node binary and compiled files. [Setup](../src/context-memory/setup.ts#L120) can refuse changed templates or paths. Update only files whose recorded ownership hashes still match, preserve edits and report exact conflicts. Keep machine-specific files out of commits. At review time the new core, tests, plugin and skill were untracked alongside local wiring. A fresh clone will not reproduce this working tree until the source is included.
- **The user needs a receipt.** A successful helper launch is insufficient. Display the latest confirmed revision, time, source, and any newer unrecorded edits. Use concise error codes for enrollment, permission, conflict and timeout. Keep the host usable during faults. Never log the raw payload.

### Current live evidence

The [host validation notes](personal-context-memory.md#L47) describe prior runs. This review did not repeat hosted conversations.

| Host | Previously observed | Remaining gap |
|---|---|---|
| Codex CLI | Delegated save, edit recovery and resume in a trusted test project | Startup instructions alone did not reliably launch the helper. Desktop remains unverified. |
| OpenCode | Native helper, skill, tool calls and a real round trip with Codex | Permission, hosted prompt exposure, check identity and durable save confirmation |
| Copilot CLI | Hook execution, skill discovery and helper launch | Automatic save and parent binding after the changes need a live run |
| VS Code Copilot | Hooks, skill and manually seeded resume after approval | Main agent used manual identity. Verify a fresh chat can save and recover autonomously. No Codex extension is needed for this integration. |
| Claude Code | Hook output | Provider credit blocked the model turn |

The prior successful cross-host trial predates the latest changes. Simulated Copilot payloads exercise wiring but cannot establish that the live host delegates or grants tool access.

## 2. What happens inside

The personal CLI runs independently of the existing MCP server and team publishing workflow. No vector database or shared sync is needed to answer “where did I stop in this worktree?”

1. Project hooks or the OpenCode plugin receive selected host events. [Hooks](../src/context-memory/hooks.ts#L80) ignore child events, detect explicit resume language, and collect recognized edit paths. Registered stop events fall through. The startup text asks the parent to delegate. It cannot give a child access to the full conversation. In an active Copilot chat the pending brief may arrive only after a tool has run, potentially after the first edit.
2. [Workspace inspection](../src/context-memory/workspace.ts#L53) scopes access by canonical Git common directory, worktree and branch or detached HEAD. A client and session binding identifies a task. [Service validation](../src/context-memory/service.ts#L15) bounds and redacts structured deltas. Supplied lists replace prior lists.
3. [SQLite storage](../src/context-memory/store.ts#L41) uses private file permissions, WAL, transactions, revision checks, event IDs, a rolling 20-revision history and file recovery rows. These are useful foundations. The events table holds deduplication receipts, not a replayable observation stream.
4. [Resume rendering](../src/context-memory/brief.ts#L7) checks selected file fingerprints and renders bounded, explicitly untrusted data. The 2,400-character JSON limit is a size guard, not a measured token cap. A successful resume should not require a model call.

### Fix in this order

| Priority | Observed failure and effect | Smallest useful repair and regression check |
|---|---|---|
| 1 · Privacy | [Checkpoint](../src/context-memory/cli.ts#L108) fingerprints raw paths before validation. An email-like synthetic filename survived as a fingerprint key in stored data after its snapshot value was redacted. [OpenCode](../integrations/opencode/context-memory.js#L95) can forward a whole short question as a goal and send unsanitized relative filenames to the helper. | Validate before fingerprinting, queueing or sending. Drop paths altered by redaction. Never automatically reuse a prompt as a goal. Check every stored representation and mock provider input for canaries. Ordinary Q&A creates no task. |
| 2 · Task identity | [Copilot helper](../src/context-memory/adapters/copilot.ts#L69) runs resume first. [Selection](../src/context-memory/service.ts#L48) silently binds a lone open task, even when the new goal is unrelated. | Add a lookup that returns only the current binding. Restrict singleton fallback to explicit continuation. A fresh unrelated chat must neither read nor update the previous task. Require a safe read before edits when a pending resume has not arrived. |
| 3 · Recovery | [Store](../src/context-memory/store.ts#L206) clears all same-session recovery on a checkpoint even if the update omits a newly edited file. [OpenCode](../integrations/opencode/context-memory.js#L143) clears batches before enqueue and restores them on enqueue error, but never verifies a database receipt. | Persist bounded observations with a sequence number. Acknowledge only incorporated observations in the commit transaction. Kill the worker before and after commit, replay and check for exactly one update with the newer edit preserved. |
| 4 · Test truth | [OpenCode](../integrations/opencode/context-memory.js#L169) keys results by runner prefix. A passing second target replaced a failing first target. A later edit can leave a prior pass looking current. HEAD is collected but discarded for ordinary branches. | Keep a safe target identifier, exit status, commit and observation sequence. Show partial or unknown coverage when necessary. Preserve failures for other targets. A later relevant edit marks old passes historical until rerun. |
| 5 · Retry consistency | [Receipt digest](../src/context-memory/store.ts#L187) includes live fingerprints. An identical retry after a file edit produced an event conflict. A later summary can rebaseline files without rerunning checks. | Hash the canonical validated request and identity separately from workspace observations. Return the original receipt on replay. Reject changed payloads under the same ID. Do not advance verification on summary-only updates. |

Privacy, wrong-task binding, missed recovery, stale evidence and retry behavior were checked with synthetic fixtures using an isolated store or mock host. These are implementation risks, not claims that real private data was exposed.

### Optimize after correctness

- Remove avoidable work on unrelated prompts. OpenCode currently launches a helper after a `list` check. Use a minimal capability check and defer any model until a meaningful event. Keep the native skill for explicit save, correction and recovery.
- Reuse workspace resolution within one invocation. Fingerprint selected files separately. Preserve scope checks across branch changes. Avoid taking a write transaction to check schema version on every ordinary read and recheck version under lock only for migrations.
- Align busy and host deadlines. The SQLite busy timeout is 2 seconds while OpenCode's CLI timeout is 1.5 seconds. Bound work on the prompt path, record dropped or delayed observations visibly, and let the worker retry. Measure cold and warm latency including contention.
- Keep metadata bounded. Cap pending observations, expose overflow, expire inactive bindings, and define a retry window before pruning event receipts. Never discard an unacknowledged failure silently. Record timings and counts locally without content.

## 3. A local interface and a small background model

**Separate automatic capture from interpretation.** A model cannot infer a rejected approach from a filename. Where the host exposes only edits, ask the parent for a short milestone delta or accept a user correction. Never promise a universal listener, collect hidden reasoning or scrape conversation files.

### Minimal design for this Mac

1. **At session start**, establish host capability and parent identity. Use a session-scoped pending area for unbound edits. Never attach them to a guessed task. Only start a durable task for an explicit goal or substantive work with a clearly labeled provisional description.
2. **On events**, normalize approved edit metadata, safe test identities and outcomes, explicit decisions and next actions. Validate and redact before any transport. Store a small bounded SQLite queue with scope, session, task if known, sequence, kind, safe payload, timestamp and dedupe ID. Exclude raw chat, commands, stdout and diffs. Reuse the store and recovery path.
3. **After a short idle interval or explicit handoff**, wake one local worker on demand. Coalesce by task, preserve distinct failures and user corrections, then commit deterministic facts. The host never waits for generation. Resume reads the last commit plus any pending warnings immediately. On a lock or crash, preserve the queue or surface a degraded state.
4. **Optional drafting**, disabled by default. Send only a few eligible, already sanitized observations from one task to an offline process with no tools. It may suggest concise wording with source IDs or abstain. Reject missing references, stale bases, invalid schemas and changed privacy boundaries. A valid source ID alone cannot prove a sentence is true. Show suggestions separately until approved. Never let it select a task, assert test success, run commands, finish, forget or publish. User corrections take precedence.
5. **Interface**, first expose read-only status and brief preview through the existing service without changing bindings. Add a small macOS menu-bar panel if that view proves useful. Show the active worktree and task, last confirmed save, unsaved evidence, exact resume preview, and health per client. Let the user correct the next step, inspect evidence, pause capture for a project, dismiss a draft and confirm forget. Apply edits against an expected revision. Forget must purge pending observations and drafts and prevent an in-flight worker from recreating them.

A permanent LLM, localhost web server, vector search and separate MCP process are unnecessary for the first version. An on-demand worker also avoids making helper availability and additional provider turns prerequisites for every save.

### Offline feasibility experiment

This Mac has an M2 and 16 GiB RAM. Apple’s [on-device availability check](https://developer.apple.com/documentation/foundationmodels/generating-content-and-performing-tasks-with-foundation-models) returned `appleIntelligenceNotEnabled`. No setting was changed. Existing local GGUF weights ran via [llama.cpp completion](https://github.com/ggml-org/llama.cpp/blob/master/tools/completion/README.md) in offline mode. No personal sessions, network model calls or model downloads were used.

Four synthetic examples covered an explicit next action with conflicting test outcomes, a reversed Redis decision with a later file edit, an edit alone and a question alone. Each process used temperature zero, a 1,024-token context, a 110-token output limit and a JSON schema. The first prompt requested explicit decisions, next actions and evidence. A second requested only event IDs with zero for missing fields.

| Candidate | What happened |
|---|---|
| Qwen3 0.6B Q8 | Free text put event numbers into prose fields, later suggested a past test as a next step and classified an answer as a decision. Four separate free-text runs took 0.75–1.97 s each. |
| Gemma 3 1B | Preserved the corrected in-memory decision but missed the explicit next step and labeled a question as a decision. First free-text process took 25.05 s, subsequent processes 1.01–1.39 s. |
| Both in selection mode | Neither returned the exact expected pair on any of four examples. Expected decision and next IDs were (1,5), (2,0), (0,0), (0,0). Gemma repeated the example pair. Qwen selected the superseded Redis event. |
| Gemma 3 4B | The installed local model failed to load in this llama.cpp path. No quality comparison was possible. |

These are small diagnostic probes with one prompt per mode and model-specific formatting. Timings include loading and process startup. They do not measure sustained latency, battery use or general model quality. They establish that inference can run here and that the tested prompts are unsafe for unattended writes. A larger model is unnecessary until a rules-only baseline reveals what still needs interpretation.

### Delivery and acceptance

1. **Repair the five integrity cases and onboarding first.** Add the regression tests above. Repeat the packed install with no source checkout dependency and verify negative doctor statuses.
2. **Implement deterministic capture and the preview.** Verify a real Codex → OpenCode → Codex handoff, then separate Copilot CLI and VS Code UI tests with fresh parent identities, no manual seeding and a deliberate interruption. Retest Claude when credits permit. Track each host independently.
3. **Run the [planned personal trial](../plan.md#milestone-4--personal-trial-and-stopping-rule).** Require 18/20 correct next actions without re-explanation, 4/5 useful interruption recoveries, two simultaneous tasks, both directions, zero wrong-project disclosures and zero accidental publication. Add zero wrong-task writes and zero false current test passes. Measure total hosted tokens, time to first useful action and hook p95 against manual handoffs.
4. **Only then compare optional drafts** on the same held-out evidence. Track unsupported claims, missed corrections, accepted drafts, editing time and resource use. Keep drafts off if they do not reduce correction time without lowering accuracy. Harness² can evaluate synthetic cases outside the runtime. Real host permissions and personal switch outcomes still require live evidence.

### Verification performed for this review

Type checking passed. All 98 tests in 28 files passed with isolated homes. A locally packed tarball installed into an empty temporary directory with lifecycle scripts disabled. All four clients produced wiring and a separate pair of CLI processes saved and resumed a synthetic task under different client identities. This also reproduced the enrollment gap. No publication, source changes, live model-provider sessions or changes to the user's enrolled projects were made by these checks.
