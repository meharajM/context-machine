#!/usr/bin/env node
import * as os from 'node:os';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { handleHook } from './hooks.js';
import { setupContextMemory, uninstallContextMemory, type SetupOptions } from './setup.js';
import { doctorContextMemory } from './doctor.js';
import { setupCopilotContextMemory, uninstallCopilotContextMemory, doctorCopilotContextMemory } from './copilot-setup.js';
import { setupOpenCodeContextMemory, uninstallOpenCodeContextMemory, doctorOpenCodeContextMemory } from './opencode-setup.js';
import { ContextMemoryStore } from './store.js';
import { ContextMemoryService, renderCurrentBrief, validateDelta } from './service.js';
import { assertEnrolled, enrollWorkspace, inspectWorkspace } from './workspace.js';
import { assertPrivateHome } from './workspace.js';
import { legacyMemoryHome, migrateLegacyMemoryHome } from './migration.js';

function readInput(limit = 8192): Record<string, any> {
  const buffer = Buffer.alloc(limit + 1);
  let size = 0;
  while (size < buffer.length) {
    const n = fs.readSync(0, buffer, size, buffer.length - size, null);
    if (!n) break;
    size += n;
  }
  if (size > limit) throw new Error('Input too large');
  const value: unknown = JSON.parse(buffer.subarray(0, size).toString('utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected JSON object');
  return value as Record<string, any>;
}

async function main() {
  process.umask(0o077);
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { client: { type: 'string' }, session: { type: 'string' }, 'legacy-home': { type: 'string' }, 'dry-run': { type: 'boolean' }, confirm: { type: 'boolean' } },
  });
  const [command, id] = positionals;
  const home = path.resolve(process.env.CONTEXT_MEMORY_HOME || path.join(os.homedir(), '.context-machine-memory'));
  if (command === 'migrate') {
    assertPrivateHome(home, process.cwd());
    const result = await migrateLegacyMemoryHome(values['legacy-home'] || legacyMemoryHome(), home);
    console.log(JSON.stringify(result));
    return;
  }
  if (command === 'hook') {
    try {
      const input = readInput(1024 * 1024);
      const output = handleHook(id || '', positionals[2] || '', input, home);
      if (output) console.log(output);
    } catch { /* Hooks must never interrupt the host. */ }
    return;
  }
  if (['setup', 'doctor', 'uninstall'].includes(command || '')) {
    const client = values.client;
    if (client !== 'codex' && client !== 'claude' && client !== 'copilot' && client !== 'opencode') throw new Error('Client required');
    const cli = fileURLToPath(import.meta.url);
    const root = path.resolve(path.dirname(cli), '../..');
    const common = { cwd: process.cwd(), node: process.execPath, cli,
      skill: path.join(root, 'skills/context-machine-memory/SKILL.md'), dryRun: values['dry-run'] };
    let result: unknown;
    if (client === 'copilot') {
      const options = { ...common, client } as const;
      result = command === 'setup' ? setupCopilotContextMemory(options) : command === 'uninstall' ? uninstallCopilotContextMemory(options) : doctorCopilotContextMemory(options);
    } else if (client === 'opencode') {
      const options = { ...common, client } as const;
      result = command === 'setup' ? setupOpenCodeContextMemory(options) : command === 'uninstall' ? uninstallOpenCodeContextMemory(options) : doctorOpenCodeContextMemory(options);
    } else {
      const options: SetupOptions = { ...common, client };
      result = command === 'setup' ? setupContextMemory(options) : command === 'uninstall' ? uninstallContextMemory(options) : doctorContextMemory(options);
    }
    console.log(JSON.stringify(result));
    return;
  }
  if (command === 'enroll') {
    enrollWorkspace(process.cwd(), home);
    console.log(JSON.stringify({ enrolled: true }));
    return;
  }
  if (!command || command === 'help') {
    console.log('context-machine-memory enroll|start|checkpoint|bound|preview [id]|history id|review id|team-draft id decision-id|observations id|resume [id]|list|search|finish id|forget id|migrate [--legacy-home PATH]|setup|doctor|uninstall --client codex|claude|copilot|opencode');
    return;
  }
  const workspace = inspectWorkspace(process.cwd());
  assertEnrolled(workspace, home);
  const scope = { repoId: workspace.repoId, worktreeId: workspace.worktreeId,
    branch: workspace.branch === '(detached)' ? '(detached):' + workspace.head : workspace.branch };
  const source = { client: values.client || 'cli', sessionId: values.session || 'manual' };
  if (!/^[a-zA-Z0-9_-]{1,40}$/.test(source.client) || !/^[a-zA-Z0-9_.:-]{1,200}$/.test(source.sessionId))
    throw new Error('Invalid session identity');
  const store = new ContextMemoryStore(home);
  try {
    const service = new ContextMemoryService(store);
    let result: unknown;
    switch (command) {
      case 'start': {
        const input = validateDelta(readInput());
        const observed = inspectWorkspace(process.cwd(), input.paths || []);
        const task = service.start(scope, input, source, observed.fingerprint);
        result = { id: task.id, revision: task.revision };
        break;
      }
      case 'checkpoint': {
        const input = readInput();
        const current = store.getTask(scope, input.id);
        if (!current) throw new Error('Task not found');
        const delta = validateDelta(input.delta);
        const observed = inspectWorkspace(process.cwd(), delta.paths ?? current.snapshot.paths ?? []);
        const task = service.checkpoint(scope, input.id, input.revision, input.eventId || randomUUID(), delta, source, observed.fingerprint, input.proposals ?? [], input.acknowledged ?? []);
        result = { id: task.id, revision: task.revision };
        break;
      }
      case 'observe-check': {
        const input = readInput();
        const task = service.bound(scope, source);
        if (task) {
          const paths = [...new Set([...(task.snapshot.paths ?? []), ...store.getRecovery(scope, task.id)])].slice(0, 12);
          const observed = inspectWorkspace(process.cwd(), paths);
          store.recordCheck(scope, source, input.name, input.result, observed.fingerprint, observed.head);
        }
        result = { recorded: !!task };
        break;
      }
      case 'team-draft': {
        const decisionId = positionals[2];
        if (!id || !decisionId) throw new Error('Task and decision IDs required');
        const task = store.getTask(scope, id);
        const decision = task?.decisionHistory?.find(d => d.id === decisionId && d.status === 'accepted');
        if (!decision || !decision.reason || task?.decisionHistory?.some(d => d.status === 'proposed' && d.replaces === decision.id))
          throw new Error('Accepted undisputed decision with rationale required');
        result = { status: 'candidate', scope: decision.topic, choice: decision.choice, reason: decision.reason,
          reviewRequired: true };
        break;
      }
      case 'observations': {
        if (!id) throw new Error('Task ID required');
        result = store.observations(scope, id);
        break;
      }
      case 'history': {
        if (!id) throw new Error('Task ID required');
        const task = store.getTask(scope, id);
        if (!task) throw new Error('Task unavailable');
        result = (task.decisionHistory ?? []).map(({ id, topic, choice, reason, replaces, status, reviewedAt }) =>
          ({ id, topic, choice, reason, replaces, status, reviewedAt }));
        break;
      }
      case 'bound': {
        const task = service.bound(scope, source);
        result = task ? { id: task.id, revision: task.revision } : {};
        break;
      }
      case 'preview': {
        const task = id ? store.getTask(scope, id) : service.bound(scope, source);
        if (!task) throw new Error('Task unavailable');
        result = renderCurrentBrief(task, store, process.cwd());
        break;
      }
      case 'review': {
        if (!id) throw new Error('Task ID required');
        const task = store.getTask(scope, id);
        const pending = task?.decisionHistory?.filter(d => d.status === 'proposed') ?? [];
        if (!task || !pending.length) throw new Error('No proposals');
        // Read the response directly from the terminal. This is a convenience
        // confirmation, not authentication against processes owned by this user.
        const tty = fs.openSync('/dev/tty', 'r+');
        try {
          const safe = (s: string) => s.replace(/[\x00-\x1f\x7f]/g, ' ');
          const menu = pending.map((d, i) => {
            const old = task.decisionHistory?.find(x => x.id === d.replaces);
            const evidence = (d.evidenceRecords ?? []).map(e => e.kind + ' ' + JSON.stringify(e.payload)).join(' | ');
            return `${i + 1}. ${safe(d.topic)} — ${safe(d.choice)}${d.reason ? ' (' + safe(d.reason) + ')' : ''}` +
              (old ? '\n   Replaces ' + safe(old.choice) : '') + (evidence ? '\n   Evidence ' + safe(evidence) : '');
          }).join('\n');
          fs.writeSync(tty, `Task ${task.id} revision ${task.revision}\n${menu}\nSelect number and accept or reject (blank cancels): `);
          const buffer = Buffer.alloc(128);
          const count = fs.readSync(tty, buffer, 0, buffer.length, null);
          const answer = /^(\d+) (accept|reject)$/.exec(buffer.subarray(0, count).toString('utf8').trim());
          if (!answer) { result = { cancelled: true }; break; }
          const decision = pending[Number(answer[1]) - 1];
          if (!decision) throw new Error('Invalid selection');
          const updated = store.reviewDecision(scope, id, task.revision, decision.id, answer[2] as 'accept' | 'reject');
          result = { id, revision: updated.revision };
        } finally { fs.closeSync(tty); }
        break;
      }
      case 'resume': {
        const selection = service.resume(scope, source, id);
        if (!selection.task) { result = selection; break; }
        const task = selection.task;
        result = renderCurrentBrief(task, store, process.cwd());
        break;
      }
      case 'search':
      case 'list': {
        const query = command === 'search' ? readInput().query : '';
        if (typeof query !== 'string' || query.length > 200) throw new Error('Invalid query');
        result = service.list(scope).filter(task => task.snapshot.goal.toLowerCase().includes(query.toLowerCase())).slice(0, 50).map(task => ({
        id: task.id, title: task.snapshot.goal, state: task.state, revision: task.revision, updatedAt: task.updatedAt,
      })); break;
      }
      case 'finish': if (!id) throw new Error('Task ID required'); { const task = service.finish(scope, id); result = { id: task.id, revision: task.revision, state: task.state }; } break;
      case 'forget': if (!id || !values.confirm) throw new Error('Task ID and --confirm required'); service.forget(scope, id); result = { forgotten: true }; break;
      default: throw new Error('Unknown command');
    }
    console.log(typeof result === 'string' ? result : JSON.stringify(result));
  } finally { store.close(); }
}
main().catch(() => {
  console.error('Context Machine Memory command failed. Check input, workspace enrollment and task revision.');
  process.exitCode = 1;
});
