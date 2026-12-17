#!/usr/bin/env node
import * as os from 'node:os';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { handleHook } from './hooks.js';
import { setupContextMemory, uninstallContextMemory, type SetupOptions } from './setup.js';
import { doctorContextMemory } from './doctor.js';
import { setupCopilotContextMemory, uninstallCopilotContextMemory, doctorCopilotContextMemory } from './copilot-setup.js';
import { setupOpenCodeContextMemory, uninstallOpenCodeContextMemory, doctorOpenCodeContextMemory } from './opencode-setup.js';
import { ContextMemoryStore, checkTargets, safeCheckPath } from './store.js';
import { ContextMemoryService, renderCurrentBrief, renderStartupRules, validateDelta } from './service.js';
import { decisionConflicts, describeDecision, isActiveDecision, type ReviewAction } from './decisions.js';
import { redactText } from './redact.js';
import { assertEnrolled, enrollWorkspace, inspectWorkspace } from './workspace.js';
import { assertPrivateHome } from './workspace.js';
import { legacyMemoryHome, migrateLegacyMemoryHome } from './migration.js';
import { installRuntime, RuntimeIntegrityError, setupWizard } from './installer.js';
import { doctorAgentComponents, installAgentComponents, uninstallAgentComponents, type ComponentClient } from './components.js';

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
  if (process.argv[2] === 'engine') {
    const { runEngine } = await import('./engine-cli.js');
    console.log(await runEngine(process.argv.slice(3), () => readInput(262144)));
    return;
  }
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { new: { type: 'boolean' }, global: { type: 'boolean' }, project: { type: 'boolean' }, client: { type: 'string' }, session: { type: 'string' }, 'legacy-home': { type: 'string' }, 'dry-run': { type: 'boolean' }, confirm: { type: 'boolean' }, yes: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
  });
  const [command, id] = positionals;
  if (values.new && command !== 'start') throw new Error('--new requires start');
  const home = path.resolve(process.env.CONTEXT_MEMORY_HOME || path.join(os.homedir(), '.context-machine-memory'));
  if (values.help) {
    console.log('Context Machine Memory\n\nRun without arguments in a Git project to open setup.\n' +
      '  setup [--yes] [--dry-run]       Configure detected agents globally\n' +
      '  setup --client NAME             Configure one agent globally\n' +
      '  --project                       Use project configuration instead\n' +
      '  start [--new]                   Save a goal or explicitly start a separate task\n' +
      '  enroll                          Enroll the current project\n' +
      '  doctor --client NAME            Inspect an integration\n' +
      '  uninstall --client NAME         Remove an integration\n' +
      '  rules | list | resume [ID]      Inspect project memory\n\n' +
      'Agent names: codex, claude, opencode, copilot');
    return;
  }
  if (command === 'doctor' || (!values['dry-run'] && ((!command && (process.stdin.isTTY || values.yes)) || command === 'setup'))) {
    const cli = fileURLToPath(import.meta.url);
    let installed: string;
    try { installed = installRuntime(cli, command !== 'doctor'); }
    catch (error) {
      if (command !== 'doctor' || !(error instanceof RuntimeIntegrityError)) throw error;
      console.error(error.message);
      process.exitCode = 1;
      return;
    }
    if (installed !== cli) {
      const child = spawnSync(process.execPath, [installed, ...process.argv.slice(2)], { stdio: 'inherit' });
      if (child.error) throw child.error;
      process.exitCode = child.status ?? 1;
      return;
    }
  }
  if ((!command && (process.stdin.isTTY || values.yes)) || (command === 'setup' && !values.client)) {
    try { await setupWizard(fileURLToPath(import.meta.url), home, !!values.yes, !!values['dry-run'], !values.project); }
    catch (error) {
      console.error(error instanceof Error ? error.message : 'Setup failed');
      process.exitCode = 1;
    }
    return;
  }
  if (command === 'migrate') {
    assertPrivateHome(home, process.cwd());
    const result = await migrateLegacyMemoryHome(values['legacy-home'] || legacyMemoryHome(), home);
    console.log(JSON.stringify(result));
    return;
  }
  if (command === 'hook') {
    try {
      const input = readInput(1024 * 1024);
        const output = handleHook(id || '', positionals[2] || '', input, home, !!values.global);
      if (output) console.log(output);
    } catch { /* Hooks must never interrupt the host. */ }
    return;
  }
  if (['setup', 'doctor', 'uninstall'].includes(command || '')) {
    const client = values.client;
    if (client !== 'codex' && client !== 'claude' && client !== 'copilot' && client !== 'opencode') throw new Error('Client required');
    const cli = fileURLToPath(import.meta.url);
    const root = path.resolve(path.dirname(cli), '../..');
    const global = !values.project;
    const cwd = global ? os.homedir() : process.cwd();
    const common = { cwd, global, node: process.execPath, cli,
      skill: path.join(root, 'skills/context-machine-memory/SKILL.md'), dryRun: values['dry-run'] };
    let result: unknown;
    const components = { cwd, global, client: client as ComponentClient, skillsRoot: path.join(root, 'skills'), dryRun: values['dry-run'] };
    if (command === 'setup') {
      installAgentComponents({ ...components, dryRun: true });
      if (global && client === 'copilot') installAgentComponents({ ...components, vscode: true, dryRun: true });
    }
    if (client === 'copilot') {
      const options = { ...common, client } as const;
      const memory = command === 'setup' ? setupCopilotContextMemory(options) : command === 'uninstall' ? uninstallCopilotContextMemory(options) : doctorCopilotContextMemory(options);
      const bundled = command === 'setup' ? installAgentComponents(components) : command === 'uninstall' ? uninstallAgentComponents(components) : doctorAgentComponents(components);
      if (global && command === 'setup' && Array.isArray(bundled)) bundled.push(...installAgentComponents({ ...components, vscode: true }));
      if (global && command === 'doctor') {
        const vscode = doctorAgentComponents({ ...components, vscode: true });
        result = { memory, bundled, vscode };
      } else result = { memory, bundled };
    } else if (client === 'opencode') {
      const options = { ...common, client } as const;
      const memory = command === 'setup' ? setupOpenCodeContextMemory(options) : command === 'uninstall' ? uninstallOpenCodeContextMemory(options) : doctorOpenCodeContextMemory(options);
      const bundled = command === 'setup' ? installAgentComponents(components) : command === 'uninstall' ? uninstallAgentComponents(components) : doctorAgentComponents(components);
      result = { memory, bundled };
    } else {
      const options: SetupOptions = { ...common, client };
      const memory = command === 'setup' ? setupContextMemory(options) : command === 'uninstall' ? uninstallContextMemory(options) : doctorContextMemory(options);
      const bundled = command === 'setup' ? installAgentComponents(components) : command === 'uninstall' ? uninstallAgentComponents(components) : doctorAgentComponents(components);
      result = { memory, bundled };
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
    console.log('context-machine-memory enroll|start|checkpoint|bound|preview [id]|history id|rules|guidance|review id|team-draft id decision-id|observations id|resume [id]|list|search|finish id|forget id|migrate [--legacy-home PATH]|setup|doctor|uninstall --client codex|claude|copilot|opencode');
    return;
  }
  const workspace = inspectWorkspace(process.cwd(), [], home);
  assertEnrolled(workspace, home);
  const scope = { repoId: workspace.repoId, repoName: workspace.repoName, worktreeId: workspace.worktreeId, worktreeName: workspace.worktreeName,
    branch: workspace.branch === '(detached)' ? '(detached):' + workspace.head : workspace.branch };
  const source = { client: values.client || 'cli', sessionId: values.session || 'manual' };
  if (!/^[a-zA-Z0-9_-]{1,40}$/.test(source.client) || !/^[a-zA-Z0-9_.:-]{1,200}$/.test(source.sessionId))
    throw new Error('Invalid session identity');
  const store = new ContextMemoryStore(home);
  try {
    store.adoptRepo(workspace.legacyRepoId, workspace.repoId, workspace.repoName);
    const service = new ContextMemoryService(store);
    let result: unknown;
    switch (command) {
      case 'start': {
        const input = validateDelta(readInput());
        const observed = inspectWorkspace(process.cwd(), input.paths || [], home);
        const task = service.start(scope, input, source, observed.fingerprint, { newTask: values.new });
        result = { id: task.id, revision: task.revision };
        break;
      }
      case 'checkpoint': {
        const input = readInput();
        const current = store.getTask(scope, input.id);
        if (!current) throw new Error('Task not found');
        const delta = validateDelta(input.delta);
        const observed = inspectWorkspace(process.cwd(), delta.paths ?? current.snapshot.paths ?? [], home);
        const task = service.checkpoint(scope, input.id, input.revision, input.eventId || randomUUID(), delta, source, observed.fingerprint, input.proposals ?? [], input.acknowledged ?? []);
        result = { id: task.id, revision: task.revision };
        break;
      }
      case 'observe-check': {
        const input = readInput();
        const targets = checkTargets(input.name);
        const binding = store.getBindingHandle(scope, source);
        let receipt;
        if (binding && binding.task.state !== 'finished') {
          const { task } = binding;
          const paths = [...new Set([...targets, ...(task.snapshot.paths ?? []), ...store.getRecovery(scope, task.id)])]
            .filter(safeCheckPath).slice(0, 12);
          const observed = inspectWorkspace(process.cwd(), paths, home);
          receipt = store.recordCheckReceipt(scope, source, input.name, input.result, observed.fingerprint, observed.head, binding.generation,
            typeof input.eventId === 'string' ? input.eventId : undefined);
        }
        result = receipt ? { recorded: true, ...receipt } : { recorded: false };
        break;
      }
      case 'team-draft': {
        const decisionId = positionals[2];
        if (!id || !decisionId) throw new Error('Task and decision IDs required');
        const task = store.getTask(scope, id);
        const decision = task?.decisionHistory?.find(d => d.id === decisionId && d.status === 'accepted');
        if (!decision || !decision.reason || store.projectRules(scope).some(d => d.status === 'proposed' &&
          decisionConflicts(d, [decision]).length > 0))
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
        result = (task.decisionHistory ?? []).map(d => ({ ...describeDecision(d), replaces: d.replaces, reviewedAt: d.reviewedAt }));
        break;
      }
      case 'rules': {
        result = { project: { name: workspace.repoName, id: workspace.repoId },
          rules: store.projectRules(scope).filter(d => isActiveDecision(d) || d.status === 'proposed').map(describeDecision) };
        break;
      }
      case 'guidance': {
        result = renderStartupRules(scope, store, workspace.root, process.cwd());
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
        result = renderCurrentBrief(task, store, process.cwd(), home);
        break;
      }
      case 'review': {
        if (!id) throw new Error('Task ID required');
        const task = store.getTask(scope, id);
        const pending = task?.decisionHistory?.filter(d => d.status === 'proposed') ?? [];
        if (!task || !pending.length) throw new Error('No proposals');
        const rules = store.projectRules(scope);
        const conflicts = pending.map(d => decisionConflicts(d, rules));
        // Read the response directly from the terminal. This is a convenience
        // confirmation, not authentication against processes owned by this user.
        const tty = fs.openSync('/dev/tty', 'r+');
        try {
          const safe = (s: string) => s.replace(/[\x00-\x1f\x7f]/g, ' ');
          const menu = pending.map((d, i) => {
            const describe = (rule: typeof d) => {
              const info = describeDecision(rule);
              return safe(info.choice + ' | scope ' + JSON.stringify(info.appliesTo) +
                (info.origin ? ' | branch ' + info.origin.branch + ', worktree ' + info.origin.worktree : ''));
            };
            const evidence = (d.evidenceRecords ?? []).map(e => e.kind + ' ' + JSON.stringify(e.payload)).join(' | ');
            return `${i + 1}. ${safe(d.topic)} — ${describe(d)}${d.reason ? ' (' + safe(d.reason) + ')' : ''}` +
              conflicts[i].map(old => '\n   Conflicts with ' + describe(old)).join('') +
              (evidence ? '\n   Evidence ' + safe(evidence) : '');
          }).join('\n');
          fs.writeSync(tty, `Task ${task.id} revision ${task.revision}\n${menu}\nSelect number and accept, reject, override or keep-both (blank cancels). Override supersedes the listed rules in their full scope: `);
          const buffer = Buffer.alloc(128);
          const count = fs.readSync(tty, buffer, 0, buffer.length, null);
          const answer = /^(\d+) (accept|reject|override|keep-both)$/.exec(buffer.subarray(0, count).toString('utf8').trim());
          if (!answer) { result = { cancelled: true }; break; }
          const decision = pending[Number(answer[1]) - 1];
          if (!decision) throw new Error('Invalid selection');
          const updated = store.reviewDecision(scope, id, task.revision, decision.id, answer[2] as ReviewAction,
            conflicts[Number(answer[1]) - 1].map(d => d.id));
          result = { id, revision: updated.revision };
        } finally { fs.closeSync(tty); }
        break;
      }
      case 'resume': {
        const selection = service.resume(scope, source, id);
        if (!selection.task) { result = selection; break; }
        const task = selection.task;
        result = renderCurrentBrief(task, store, process.cwd(), home);
        break;
      }
      case 'search':
      case 'list': {
        const query = command === 'search' ? readInput().query : '';
        if (typeof query !== 'string' || query.length > 200) throw new Error('Invalid query');
        result = service.list(scope).filter(task => task.snapshot.goal.toLowerCase().includes(query.toLowerCase())).slice(0, 50).map(task => ({
        id: task.id, title: task.snapshot.goal, state: task.state, revision: task.revision, updatedAt: task.updatedAt,
        savedFrom: { branch: redactText(task.lastScope?.branch ?? task.scope.branch),
          worktree: redactText(task.lastScope?.worktreeName ?? task.scope.worktreeName ?? task.scope.worktreeId.slice(0, 12)) },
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
