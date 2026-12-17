# Context Machine Memory

Context Machine Memory stores private task checkpoints on this machine and lets Codex, Claude Code, GitHub Copilot and OpenCode resume work across an enrolled Git project. It uses Node 24 with built-in SQLite. Existing ContextEngine MCP and team skills remain available separately.

## Try a manual handoff

Use the [CLI setup](../README.md#install-local-memory) first. Define this shell function in the same terminal to run the examples. Run the example in a disposable Git project.

```sh
context-machine-memory() { npx --yes @mhrj/context-machine "$@"; }
context-machine-memory enroll
printf '%s' '{"goal":"Fix retry handling","constraints":["Keep existing dependencies"]}' | context-machine-memory start
context-machine-memory resume
```

Use the returned task ID and revision to save progress. Supply a unique event ID for each change and reuse it when retrying the same write.

```sh
printf '%s' '{"id":"TASK_ID","revision":1,"eventId":"retry-1","delta":{"done":["Queue implemented"],"next":"Run retry tests"}}' | context-machine-memory checkpoint
context-machine-memory resume TASK_ID
context-machine-memory finish TASK_ID
```

For multiple open tasks, resume with the selected ID. Use `context-machine-memory list` to inspect tasks across the project. Each entry identifies its last saved branch and worktree. Deletion requires `context-machine-memory forget TASK_ID --confirm`. Set `CONTEXT_MEMORY_HOME` to a private directory for isolated testing.

## Agent setup

Run `context-machine-memory setup --client codex --dry-run` or substitute `claude`, `copilot` or `opencode`. Review the paths, then repeat without `--dry-run` to install user hooks and skills. Run `context-machine-memory doctor --client codex` to inspect wiring. Use `context-machine-memory uninstall --client codex` to remove owned wiring. Uninstall leaves stored tasks intact. Add `--project` when removing an older project installation.

For Copilot CLI, trust the project folder before expecting repository hooks to run. Review the installed files and host trust prompts. OpenCode uses the model selected in your own project or session.

The wizard installs the runtime in `~/.context-machine-cli`. Generated hooks and agent definitions use absolute paths. Rerun setup if Node moves. Global setup stores integration files in user configuration directories and identifies projects when hooks run. It does not write integration files into repositories.

The prompt hook recognizes explicit resume phrases. For Copilot, a new session can receive the brief at session start. In an active chat, the next successful tool result carries the brief after an explicit resume request. If no tool runs, use the CLI to resume. Unrelated prompts receive no brief. Hooks require a host version that supports the configured events and may require project trust or approval. For Copilot, the first recognized successful file edit creates a minimal recovery task when the session has no binding. The helper can enrich it with goals, decisions and checks through the skill or CLI. Other clients still rely on a saved task for recovery. An unexpected exit can recover only previously saved information and observed file metadata. Hosted agents may transmit retrieved context to their model provider.

Stored text is untrusted. Review current files and verification results before continuing. Redaction is pattern-based and cannot guarantee removal of every secret. Keep private data outside synchronized folders. The host can delegate context-memory operations to the installed helper. Hooks request delegation at session start, and the main agent must send milestone updates. A native subagent cannot independently listen to the parent conversation or guarantee a persistent background session. No transcript scanning is used.

## Codex sandbox and trust

Project hooks require a trusted project. Review the installed hook commands before approving them in Codex. The agent also needs write access to the private SQLite directory for checkpoints and session bindings. For a scoped CLI session, use

```sh
codex --add-dir "$HOME/.context-machine-memory"
```

If using `CONTEXT_MEMORY_HOME`, pass its absolute path instead and make sure the hook and agent process receive the same value. Grant only the context-memory directory. Desktop sandbox behavior must be checked separately. The live Codex CLI probe used a disposable trusted project, a private client home and an explicitly writable context-memory directory.

## Live verification — 16 December 2026

Tests used disposable Git worktrees and separate context-memory storage.

| Client | Observed result |
|---|---|
| Codex CLI 0.177.1 | Native delegated checkpoint, patch recovery and fresh-session resume passed. Hook-only delegation was unreliable. Project hooks require trust; the isolated probe used the host's trust bypass. |
| OpenCode 2.4.3 | The free model `opencode/deepseek-v4.1-flash-free` used native skill and tool calls. The plugin launched a background helper and queued checkpoints. |
| Codex ↔ OpenCode | A real Codex task resumed in OpenCode, passed a test and saved revision 4. A fresh Codex session resumed the updated task and verified the test. |
| Copilot CLI 1.0.127 | Native hooks, skill discovery and background helper launch worked. Automatic checkpoint execution remained unverified under noninteractive permissions. |
| VS Code Copilot | Native hooks and skill reading worked. A fresh UI chat resumed a manually seeded context-memory task after terminal approval. The main agent ran the command and used the default CLI identity, so automatic background checkpointing and parent binding remain unverified. |
| Claude Code | An earlier modern-version probe verified hook output. Real model calls with 0.2.115 and 2.0.76 returned `Credit balance is too low` before tools ran. Live handoff remains blocked. |

Copilot hook recovery and session binding have been verified with installed command hooks and simulated native payloads. A new live Copilot model turn has not been verified with these changes. The OpenCode plugin can start its helper directly when permitted. Other clients rely on the model to follow the startup directive. Hosted model behavior and host permissions can prevent a save. Review the saved task with `context-machine-memory list` and `resume` before relying on it.

The latest isolated Copilot CLI 1.0.127 probe discovered the skill. Model turns failed without authentication, and a retry with the available GitHub OAuth token timed out fetching the model catalog. VS Code 1.133.0 opened an isolated profile with Copilot Chat 0.61.0, but its chat command produced no observable checkpoint. The available UI automation selected the existing Code process. Claude Code setup and doctor passed, while its live checkpoint failed with `Credit balance is too low`. Codex Desktop UI access was denied by the computer-use safety restriction. These live paths remain unverified.

In a Codex CLI 0.177.1 probe, passing and failing test commands had different exit codes in the model JSON events. The corresponding PostToolUse hook payloads contained a plain response string without a machine-readable exit status. The integration therefore keeps Codex checks agent-reported and does not infer success from output text.

The full automated suite and package smoke tests passed. A disposable Codex CLI → OpenCode free-model → Codex run preserved a corrected choice in the stored brief. Both approvals were simulated through a terminal. Interactive review, preview and local team drafting passed in a disposable PTY. The final model answer was not scored. A forced writer termination also passed the recovery regression test. The planned 20-switch personal trial remains pending.

An isolated 30-call probe measured unrelated prompts at 67.1 ms median and 83.6 ms p95, with no output. Resume measured 113.9 ms median and 116.6 ms p95, with a 449-byte JSON envelope. These are local subprocess timings, not model latency.

### Personal trial

## Follow-up live verification — 17 December 2026

The installed latest package was `@mhrj/context-machine@0.2.3`. `doctor` passed for Codex, OpenCode and Copilot with no reported issues. The disposable no-Git test workspace used Node 24.22.2, Codex CLI 0.177.1, OpenCode 2.4.3 and VS Code 1.133.0. No source files in the product repository were changed during the live probes.

| Check | Observed result |
|---|---|
| Codex checkpoint → OpenCode resume | Passed. Codex saved after an explicit request. OpenCode loaded the saved next action, implemented it, ran five passing tests and saved revision 3. |
| OpenCode → VS Code Copilot resume | Passed. Copilot resumed the same task in a fresh UI chat, verified five tests and saved revision 4. Copilot's terminal confirmations were approved individually. |
| Ordinary Codex task | In one `codex exec` run, the store got a goal-only task but no edits or checks. A patch-only follow-up also produced no task. Codex native patch paths were installed; shell redirection is not represented as safe file-path evidence by the current hook parser. |
| Ordinary OpenCode task | The task completed with passing tests, but no new memory task was created. An instrumented replay confirmed the plugin loaded and its hooks fired. The installed runtime lacked adjacent `redact.js`, so the fallback dropped edit paths. Supplying that module in a separate replay captured the path. |
| Ordinary VS Code Copilot task | Passed for path recovery. The UI created a generic recovery task with two changed-path observations after an edit. Its test command outcome did not appear as structured check evidence in this run. |
| VS Code ContextEngine search | Passed after an individual tool approval. A synthetic no-match project correctly returned that the project had no initialized context. |
| Codex ContextEngine search | Not completed. Headless Codex denied the unannotated search tool under approval policy `never`. An interactive retry could not refresh the signed-out token. No approval settings or credentials were changed. |

**Package test status.** `npm run lint` passed. In the parallel Vitest run, 119/120 tests passed and the 5-second cross-process round-trip timed out. The round-trip passed alone in 4.6 seconds. A serial run passed all 120 tests. These results identify a timing-sensitive test under parallel load, not a proven product defect.

The OpenCode redactor omission and dropped pre-task edits are release-blocking. The exact fixes, ownership, sequencing and acceptance gates are in the [reliability repair plan](../plan.md#reliability-repair-plan-from-the-023-user-trial). This sample confirms a successful explicit cross-agent handoff and individual automatic path recovery in Copilot. It does not show reliable automatic capture across all three agents.

### Personal trial

For 20 real switches, keep a private log outside the repository. Record the source and destination agent, whether the next action was correct without re-explanation, and whether the switch followed an interruption. Include both directions, two concurrent tasks, a reversal and five interruptions. Aim for 18 correct handoffs and four useful interruption recoveries. Stop and investigate any wrong-task disclosure, invented approval or stale result presented as current.

Compare similar tasks with a manual handoff. If your host exposes token counts, record input, cached input and output for both turns, including helper calls where available. Mark missing usage as unknown. A scripted test cannot establish the personal trial result.

### Codex token sample

One matched synthetic two-turn task used 144,187 input tokens (119,812 cached) and 745 output tokens with a manual handoff. An explicitly saved memory handoff used 230,298 input tokens (214,932 cached) and 1,127 output tokens. Both completed the test. The first automatic-save attempt created no task. Prompt wording, cache state and model behavior differed, and child usage may be incomplete. This sample does not demonstrate token savings or reliable automatic saving.

### Harness² evaluation

The earlier renderer candidate was declined because it omitted successful checks and added complexity. The current decision-selection loop used one sanitized synthetic task. Its first run used the wrong patch filename. The retry produced the requested patch and summary. The initial grade was 0/1 because the check lacked a Git index. After initializing the baseline index in the isolated evaluation workspaces, the selected patch and baseline each passed 1/1. Five independent assertions also passed for the selected patch. The production selector already implements the same suppression rule, so the patch was declined. This evaluation does not measure host token savings or real task accuracy.

## Move an existing local store

Stop clients using the old store before migrating. From this checkout, run

```sh
node build/context-memory/cli.js migrate
```

This copies the previous default store at `~/.context-passport` into
`~/.context-machine-memory` and preserves the original. For a custom location,
use `--legacy-home PATH` and set `CONTEXT_MEMORY_HOME` for the destination.
The command refuses to overwrite a populated destination. Changes made by old
clients after the copy will remain in the old store.

Run `npm run build` before installing the renamed hooks with
`node build/context-memory/cli.js setup --client copilot` or the client of your
choice. Review the generated hooks and trust them in the host.

## Decision review and evidence

At a meaningful milestone, send `proposals` alongside the existing checkpoint delta. Use a stable event ID for retries. A proposal has a topic and choice, with an optional reason, predecessor ID in `replaces`, and up to five observation IDs in `evidence`. A correction references the currently accepted decision. The service rejects stale replacements and foreign evidence.

Use `observations TASK_ID` to inspect pending evidence. Include an `acknowledged` array of observation IDs in a checkpoint only after incorporating them. A save without these IDs leaves recovery warnings in place. OpenCode records recognized test targets separately where a task is already bound. Other hosts may supply only agent-reported checks. A result describes its recorded target and tracked files, with freshness limited to the observed fingerprints.

Use `preview TASK_ID` to inspect the current brief without binding a session. Use `history TASK_ID` for decision IDs and previous statuses. Run `review TASK_ID` in your terminal to accept or reject a pending proposal. The command reads directly from the terminal and checks the revision when saving. This confirmation is a local convenience and cannot authenticate you against other processes running as your user. Agents should never run the review command on your behalf. Review a pending correction before relying on the affected choice.

For a reusable accepted decision with a reason, `team-draft TASK_ID DECISION_ID` prints a candidate for review. Check its scope and content before following the team-memory capture workflow. It creates no shared file and publishes nothing. Pattern-based redaction can miss sensitive text.

## Project instructions across branches

The normalized `origin` remote identifies the project across local clones and worktrees. Without a usable remote, the Git common directory identifies the project. For a folder outside Git, setup uses the absolute folder path as its identity and resolves enrolled subfolders to that root. Moving the folder or initializing Git changes its identity, so existing folder memory will not automatically appear under the new identity. Existing directory-based Git records are adopted when the original checkout is opened. Changing the remote changes the project identity. Global hooks enroll projects automatically.

Use `context-machine-memory rules` to see active and pending instructions, their scope and their source branch and worktree. Instructions are project-wide by default. Agents can explicitly scope an instruction to a branch, worktree, task or repository-relative path. Path rules should be checked for the target file before editing.

For example, an agent can include this in a checkpoint:

```json
{
  "proposals": [
    {
      "kind": "instruction",
      "topic": "dependency-policy",
      "choice": "Use existing dependencies only",
      "appliesTo": { "kind": "project" }
    }
  ]
}
```

Place `proposals` alongside `id`, `revision`, `eventId` and `delta`. An explicit instruction with no detected conflict is recorded as agent-reported. When the same topic has a different active choice in an overlapping scope, the new instruction remains pending. The agent should show both instructions and their sources, then ask whether to override or keep both. Run `context-machine-memory review TASK_ID` yourself and select `N override` or `N keep-both`. Override supersedes all listed conflicting rules in their full scope. Keep-both preserves both; agents should show both when the conflict is relevant and ask before taking an action that cannot satisfy both.

Conflict detection depends on the agent assigning the same topic to related instructions. Review `rules` if an instruction appears missing or mislabeled. Finishing a task preserves its rules. Forgetting a task also deletes the rules originally stored with it. Local processes running as your user can access the store.

## Installer and handoff trial

The December 16 trial used disposable Git projects, separate memory stores and isolated host settings. A packaged CLI installed the selected integrations, repeated setup without changes, passed all four doctor commands and removed owned wiring while retaining memory. Interactive selection, cross-worktree resume, equivalent SSH and HTTPS remotes, and keep-both review worked. Agent discovery in the interactive trial used simulated CLI entries. A separate dry run on the machine detected the installed CLIs and bundled VS Code Copilot extension.

A real Codex → OpenCode free model → Codex handoff preserved the task and its test results. Codex emitted native session and tool hooks. A separate OpenCode probe invoked the skill and shell tools. Claude setup passed, but its model probe lacked authentication. Copilot CLI was unavailable on PATH. An isolated VS Code UI model turn could not be confirmed. These checks do not establish automatic capture on those unverified hosts.

The trial found and fixed a runtime restart loop with symlinked home paths and a missed bundled Copilot extension. The regression suite covers both. MCP test and smoke subprocesses now use isolated home directories to avoid reading legacy user memory.
## Reliability branch live OpenCode verification

On 17 December 2026, the local OpenCode 2.4.3 binary ran two ordinary coding requests in an isolated Git project and memory home using the free DeepSeek model. The first session added subtraction and its test. A fresh session asked to continue, added multiplication and its test, and reused the same task. Both sessions returned edit and test receipts in tool metadata, with revisions 1 and 2 respectively. A separate SQLite reader found four file observations, two passing `node --test` observations, and two session bindings on one task. Independent `node --test` passed. Setup and doctor passed after rebuilding the final plugin. This run used a synthetic repository without a Git commit, so check freshness has no commit head to compare.

Codex CLI 0.177.1 completed a separate disposable coding task, ran the tests and used child-agent tools. It disabled untrusted project configuration, so no memory database or project hook evidence was produced. A separate built-CLI replay verified patch capture, duplicate and child filtering, and interruption recovery. The installed project hooks still require review and trust through Codex before a live capture and handoff can be verified. No global trust or credentials were changed.

VS Code 1.133.0 opened a separate synthetic project in Restricted Mode. Copilot reported models unavailable until the workspace is trusted. No trust setting was changed, so this run did not verify a live UI checkpoint or MCP call. The packaged MCP passed independent protocol tests for read-only search, unchanged files, no sync and no migration on startup. A host can still ask for tool approval.

Copilot CLI 1.0.128 ran two ordinary coding turns in a disposable project with an isolated Copilot home and trust limited to that folder. The first probe exposed raw `apply_patch` arguments, which the adapter now handles. The final run produced one provisional task, two session bindings and four file observations. The fresh session extended the implementation, and an independent `node --test` passed all three tests. Both turns started the helper, but it did not save a semantic checkpoint with a known goal. Copilot test results remain agent-reported. Scoped command permissions were needed for the helper and test.

The final built CLI’s 30-call local probe measured unrelated prompts at 82.0 ms median and 89.8 ms p95. Resume measured 154.4 ms median and 199.4 ms p95, with a 402-byte response in this synthetic task. These timings include process startup and do not measure model latency or token savings.

Sensitive evidence paths are excluded and recognizable sensitive branch names use stable private labels. Existing databases are not scrubbed or rekeyed by this change. The MCP reads legacy data without migrating it until a mutating tool runs, so unmigrated legacy sessions may be absent from read-only results.
