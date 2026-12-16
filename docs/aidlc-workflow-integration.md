# AI-DLC ideas for Context Machine

Reviewed 16 December 2026 against [AWS Labs AI-DLC](https://github.com/awslabs/aidlc-workflows/tree/456c15bf2721172eb375792a2eecda94c649ca1a). The upstream repository is [MIT-0](https://github.com/awslabs/aidlc-workflows/blob/456c15bf2721172eb375792a2eecda94c649ca1a/LICENSE). The recommendations below adapt concepts to Context Machine. No upstream code has been copied into the runtime.

## Product boundary

Start with a private, local handoff for one developer switching AI tools in the same worktree. Let the developer explicitly publish a small, reviewed set of reusable project knowledge to the existing team-memory path. A team handoff between different machines or worktrees needs explicit task transfer and synchronization later. Do not share the private SQLite database or its raw observations.

AI-DLC is a delivery workflow with stages, gates and specialized agents. Context Machine already has a personal checkpoint service and separate team skills. Borrow the evidence and recovery patterns while keeping ordinary coding sessions lightweight.

## What to extract

| AI-DLC pattern and source | Personal use | Team use |
|---|---|---|
| [Intent capture](https://github.com/awslabs/aidlc-workflows/blob/456c15bf2721172eb375792a2eecda94c649ca1a/core/aidlc-common/stages/ideation/intent-capture.md) and [scope definition](https://github.com/awslabs/aidlc-workflows/blob/456c15bf2721172eb375792a2eecda94c649ca1a/core/aidlc-common/stages/ideation/scope-definition.md) | Capture goal, constraints, exclusions, acceptance criteria and unanswered questions when supplied. Update on explicit corrections. | Share approved scope and acceptance criteria as reviewable project artifacts. |
| [ADR template](https://github.com/awslabs/aidlc-workflows/blob/456c15bf2721172eb375792a2eecda94c649ca1a/core/knowledge/aidlc-architect-agent/adr-template.md) | Record significant choices, rationale, alternatives rejected and consequences. Mark superseded decisions. | Propose an ADR for material shared decisions through the repository review process. |
| [Recovery protocol](https://github.com/awslabs/aidlc-workflows/blob/456c15bf2721172eb375792a2eecda94c649ca1a/core/aidlc-common/protocols/stage-protocol-recovery.md) and [state template](https://github.com/awslabs/aidlc-workflows/blob/456c15bf2721172eb375792a2eecda94c649ca1a/core/knowledge/aidlc-shared/state-template.md) | Restore agreed facts, observations, event history and current task state. Keep a compact next action and pending changes. | Restore approved artifacts and shared status with provenance. Avoid treating a private session binding as a shared task. |
| [Audit format](https://github.com/awslabs/aidlc-workflows/blob/456c15bf2721172eb375792a2eecda94c649ca1a/core/knowledge/aidlc-shared/audit-format.md) | Typed events with IDs, origin, time and revision. Keep a bounded local history and distinguish user decisions from agent suggestions. | Share a curated decision or approval record with author and revision when explicitly approved. |
| [Stage learnings](https://github.com/awslabs/aidlc-workflows/blob/456c15bf2721172eb375792a2eecda94c649ca1a/core/aidlc-common/protocols/stage-protocol-learnings.md) and [learning tool](https://github.com/awslabs/aidlc-workflows/blob/456c15bf2721172eb375792a2eecda94c649ca1a/core/tools/aidlc-learnings.ts) | Capture a correction and ask whether it should apply to future work only when useful. Keep task-specific corrections scoped to that task. | Offer a reviewed project practice through team-memory capture. Widening scope requires explicit authorization and conflict review. |
| [Claim sources](https://github.com/awslabs/aidlc-workflows/blob/456c15bf2721172eb375792a2eecda94c649ca1a/core/sensors/aidlc-claim-sources.md) and [traceability](https://github.com/awslabs/aidlc-workflows/blob/456c15bf2721172eb375792a2eecda94c649ca1a/core/sensors/aidlc-traceability.md) | Link requirements and decisions to a short source reference. Link checks to exact targets and mark missing or stale evidence. | Link shared acceptance criteria to tests and reviewed decisions. Report gaps explicitly. |
| [Checkpoint protocol](https://github.com/awslabs/aidlc-workflows/blob/456c15bf2721172eb375792a2eecda94c649ca1a/core/aidlc-common/protocols/stage-protocol-checkpoint.md) and [sensor protocol](https://github.com/awslabs/aidlc-workflows/blob/456c15bf2721172eb375792a2eecda94c649ca1a/core/aidlc-common/protocols/stage-protocol-sensors.md) | Store actual check outcome, target, revision and coverage. Flag partial or unavailable verification. Require human approval for consequential actions. | Reuse CI results and existing review approvals as evidence with links. Never infer approval from a model summary. |
| [Workflow profiles](https://github.com/awslabs/aidlc-workflows/blob/456c15bf2721172eb375792a2eecda94c649ca1a/docs/guide/workflow-profiles.md) | Optional lightweight modes for bug fix, feature and refactor. Use the same memory format. | Allow project policy to require extra review for sensitive changes. Keep team rules explicit. |
| [Approval handoff](https://github.com/awslabs/aidlc-workflows/blob/456c15bf2721172eb375792a2eecda94c649ca1a/core/aidlc-common/stages/ideation/approval-handoff.md) | Produce a small reviewable handoff at meaningful milestones. Confirm consequential changes to scope. | Review proposed shared decisions and record actual approval, including scope and version. |

## Capture contract

Extend the current snapshot in [store.ts](../src/context-memory/store.ts) incrementally. The current fields already cover goal, constraints, done, decisions, avoid, checks, blocker, next and paths. Keep existing clients compatible. Add provenance and explicit status for the evidence that needs it.

A proposed observation is a bounded record with event ID, task ID when bound, worktree/branch scope, client/session, sequence, kind, sanitized payload and source reference. Use a local timestamp for display and sequence/revision for ordering. Assign identifiers in code. Keep an unbound observation private until the user or explicit resume selects a task.

| Kind | Evidence and handling |
|---|---|
| user_constraint / user_correction | Explicit user statement, scope, supersedes reference when applicable. Capture only when a host provides a permitted signal or the agent sends a concise update. |
| decision | Choice, reason, alternatives, status proposed/accepted/superseded and source. Mark as proposed when approval is missing. |
| progress / blocker / next | Short milestone or unresolved issue with source. Distinguish suggested next actions from user-directed actions. |
| file_changed | Safe relative path, observed fingerprint and sequence. Do not collect file bodies or diffs. |
| check_result | Safe check identity and target, exit status, observed revision/fingerprint, coverage and time. Preserve distinct failed targets and mark stale after relevant changes. |
| approval | Actor, scope, exact proposal revision and decision. Only record human approval from an actual user action. |
| learning | Correction, scope, evidence and status. Project/team practices require explicit promotion. |

Use strict validation and redaction before persistence or model input. No raw prompts, hidden reasoning, terminal logs, secrets or unrelated conversations. Redaction is imperfect. Exclude sensitive paths and show a capture pause control. Hosted agents may receive the brief through their model provider.

## Personal workflow

1. Hooks collect supported edit metadata and check results. The agent supplies concise decisions and user corrections at milestones when the host cannot expose them. A missing source stays unknown.
2. Persist bounded observations locally before acknowledging them. In one transaction, update the snapshot and acknowledge only incorporated events. Preserve later edits and use revision checks on retry.
3. A deterministic reducer builds the brief. An optional local model can suggest wording or classify already sanitized notes with source IDs. Keep suggestions separate until accepted. The model cannot choose tasks, invent approvals or report a test as passed.
4. On explicit resume, select the bound task or ask the user to choose. Return goal, constraints, decisions, rejected approaches, checks, blocker, next action, changed paths and drift warnings. Include missing evidence.
5. Let a user inspect, correct, pause or forget a task. A small local status view can show capture health and the exact resume preview.

Example

- Codex receives a request to fix retries without dependencies. The user rejects timestamps after collisions and approves operation IDs.
- The adapter records a failed retry test and a passed logging test separately. An edit after the test makes that test historical.
- OpenCode resumes the explicitly selected task and sees the approved choice, the collision evidence, the failed retry target and the need to rerun it. It verifies the working tree before editing.
- If only a file path was observed, the brief says so. It does not claim the decision was captured.

## Team workflow

Use the existing [team memory router](../skills/team-project-memory/SKILL.md) and [capture skill](../skills/team-memory-capture/SKILL.md). Search existing knowledge before publishing. An individual selects a reusable, sanitized decision or practice, reviews its proposed scope and source, and explicitly approves publication through the existing team workflow. Keep private session IDs, local paths, temporary blockers and unapproved notes out of shared artifacts.

A later teammate reads the approved project record and its status. Support a superseding record when a decision changes. Preserve ownership, review and provenance. Cross-machine transfer of active tasks should be a separate opt-in feature with access control and conflict handling.

## Implementation order

1. Repair the privacy, wrong-task binding, recovery and stale-check issues in the [existing review](context-machine-memory-review.md). Add regression tests before widening capture.
2. Extend [service.ts](../src/context-memory/service.ts) and [store.ts](../src/context-memory/store.ts) with minimal typed evidence and transactional acknowledgement. Keep existing checkpoint inputs valid. Test retries after edits, concurrent tasks and superseded decisions.
3. Update [hooks.ts](../src/context-memory/hooks.ts) and the [OpenCode adapter](../integrations/opencode/context-memory.js) to record only supported observations. Test per-client capabilities and missing events. Keep native subagents optional and avoid an extra model call for routine events.
4. Update [brief.ts](../src/context-memory/brief.ts) to render evidence status and stale checks. Add a local preview and correction path. Measure brief size and time to resume.
5. Connect explicit promotion to team-memory capture with review and conflict checks. Test that a private note never appears in shared output without approval.
6. Evaluate optional local drafting on held-out synthetic and consented examples. Compare against rules alone for unsupported claims, correction handling, latency and token costs. Keep it disabled if it adds no reliable benefit.

## What to leave upstream

Avoid importing the full lifecycle, mandatory approval gates, all specialist agents, infrastructure and deployment workflows, broad audit logs or a second orchestration engine. They add friction to everyday cross-agent handoffs. An explicit future integration can read AI-DLC artifacts with user permission if a project already uses it.

## Acceptance checks

- A correction supersedes the earlier choice and survives a switch.
- One passing target never hides a different failing target.
- An interrupted save preserves unacknowledged observations.
- An unrelated session cannot read or modify a task by default.
- Private data stays local until explicit reviewed promotion.
- Missing observations are labeled unknown. A host cannot promise a complete conversation history.
- Verify real host behavior separately from synthetic tests, including Copilot CLI and VS Code.
