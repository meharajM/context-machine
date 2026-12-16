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
import { ContextMemoryService, renderBrief, validateDelta } from './service.js';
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
    console.log('context-machine-memory enroll|start|checkpoint|resume [id]|list|search|finish id|forget id|migrate [--legacy-home PATH]|setup|doctor|uninstall --client codex|claude|copilot|opencode');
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
        const observed = inspectWorkspace(process.cwd(), input.delta?.paths ?? current.snapshot.paths ?? []);
        const task = service.checkpoint(scope, input.id, input.revision, input.eventId || randomUUID(), input.delta, source, observed.fingerprint);
        result = { id: task.id, revision: task.revision };
        break;
      }
      case 'resume': {
        const selection = service.resume(scope, source, id);
        if (!selection.task) { result = selection; break; }
        const task = selection.task;
        const observed = inspectWorkspace(process.cwd(), task.snapshot.paths || []);
        const previous = task.fingerprint as Record<string, string | null> | undefined;
        const drift = Object.keys(observed.fingerprint).filter(p => !previous || observed.fingerprint[p] !== previous[p]);
        const recovery = store.getRecovery(scope, task.id);
        result = renderBrief(task, [...drift, ...recovery.map(file => 'Unverified change: ' + file)]);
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
