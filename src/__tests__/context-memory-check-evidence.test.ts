import { expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ContextMemoryStore } from '../context-memory/store.js';
import { renderCurrentBrief } from '../context-memory/service.js';
import { inspectWorkspace } from '../context-memory/workspace.js';

const scope = { repoId: 'repo', worktreeId: 'tree', branch: 'main' };
const source = { client: 'cli', sessionId: 'manual' };
const loader = createRequire(join(process.cwd(), 'package.json')).resolve('tsx');

it('rejects unsafe or ambiguous check names and fingerprints', () => {
  const home = mkdtempSync(join(tmpdir(), 'check-validation-'));
  const store = new ContextMemoryStore(home);
  try {
    store.createTask(scope, { goal: 'Test' }, source, null);
    const { generation } = store.getBindingHandle(scope, source)!;
    for (const name of [null, '', 'echo ok', 'npm test && echo ok', 'node --test /tmp/test.ts',
      'node --test ../test.ts', 'node --test C:/private/test.ts', 'node --test .env.local',
      'node --test .npmrc', 'node --test id_rsa', 'node --test keys/app.key', 'npm test --flag',
      'node --test src//test.ts', 'node --test a.ts\necho']) {
      expect(() => store.recordCheck(scope, source, name as string, 'passed', {}, null, generation)).toThrow('Invalid check');
    }
    expect(() => store.recordCheck(scope, source, 'npm test', 'unknown' as 'passed', {}, null, generation)).toThrow('Invalid check');
    expect(() => store.recordCheck(scope, source, 'npm test', 'passed', { '../secret': 'bad' }, null, generation)).toThrow('Invalid check');
    expect(() => store.recordCheck(scope, source, 'npm test', 'passed', {}, 'private', generation)).toThrow('Invalid check');
    expect(store.observations(scope, store.getBinding(scope, source)!.id)).toHaveLength(0);
  } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
});

it('fingerprints each target and keeps a changed pass separate from an unchanged failure', () => {
  const root = mkdtempSync(join(tmpdir(), 'check-targets-'));
  const repo = join(root, 'repo');
  const home = join(root, 'home');
  let store: ContextMemoryStore | undefined;
  try {
    mkdirSync(repo);
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'ignore' });
    git('init', '-q');
    for (const file of ['a.test.ts', 'b.test.ts']) writeFileSync(join(repo, file), file);
    git('add', '.');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'initial');
    const ws = inspectWorkspace(repo, [], home);
    const realScope = { repoId: ws.repoId, worktreeId: ws.worktreeId, branch: ws.branch };
    store = new ContextMemoryStore(home);
    const task = store.createTask(realScope, { goal: 'Test' }, source, null);
    const generation = store.getBindingHandle(realScope, source)!.generation;
    const run = (name: string, result: string, eventId: string) =>
      JSON.parse(execFileSync(process.execPath, ['--import', loader, join(process.cwd(), 'src/context-memory/cli.ts'), 'observe-check'], {
        cwd: repo, env: { ...process.env, CONTEXT_MEMORY_HOME: home }, encoding: 'utf8',
        input: JSON.stringify({ name, result, eventId }),
      }));
    // Enrollment and the CLI default source must match the task binding.
    execFileSync(process.execPath, ['--import', loader, join(process.cwd(), 'src/context-memory/cli.ts'), 'enroll'], {
      cwd: repo, env: { ...process.env, CONTEXT_MEMORY_HOME: home },
    });
    expect(run('node --test a.test.ts', 'passed', 'a').recorded).toBe(true);
    expect(run('node --test b.test.ts', 'failed', 'b').recorded).toBe(true);
    expect(run('node --test a.test.ts', 'passed', 'a').recorded).toBe(false);
    const observations = store.observations(realScope, task.id);
    expect(observations).toHaveLength(2);
    expect(JSON.parse(observations[0].payload.fingerprint)).toHaveProperty('a.test.ts');
    expect(JSON.parse(observations[1].payload.fingerprint)).toHaveProperty('b.test.ts');
    writeFileSync(join(repo, 'a.test.ts'), 'changed');
    const brief = JSON.parse(renderCurrentBrief(task, store, repo, home).match(/<context-memory-data>(.*)<\/context-memory-data>/)![1]);
    expect(brief.observedChecks).toEqual([
      { name: 'node --test a.test.ts', result: 'passed', freshness: 'historical or unknown' },
      { name: 'node --test b.test.ts', result: 'failed', freshness: 'tracked files unchanged' },
    ]);
    const ids = observations.map(o => o.id);
    const acknowledged = store.checkpoint(realScope, task.id, task.revision, 'ack', {
      checks: [{ name: 'manual verification', result: 'passed' }],
    }, source, null, [], ids);
    const saved = JSON.parse(renderCurrentBrief(acknowledged, store, repo, home).match(/<context-memory-data>(.*)<\/context-memory-data>/)![1]);
    expect(saved.observedChecks).toEqual(brief.observedChecks);
    expect(saved.reportedChecks).toEqual([{ name: 'manual verification', result: 'passed', basis: 'agent reported' }]);
    expect(store.recordCheck(realScope, source, 'npm test', 'passed', {}, null, generation)).toBe(true);
  } finally { store?.close(); rmSync(root, { recursive: true, force: true }); }
});

it('rolls back a killed check before commit and preserves one killed after commit', () => {
  const home = mkdtempSync(join(tmpdir(), 'check-crash-'));
  let store = new ContextMemoryStore(home);
  try {
    const task = store.createTask(scope, { goal: 'Test' }, source, null);
    store.close();
    const module = join(process.cwd(), 'src/context-memory/store.ts');
    const worker = `
      const { ContextMemoryStore } = await import(process.argv[1]);
      const store = new ContextMemoryStore(process.argv[2]);
      const scope = { repoId: 'repo', worktreeId: 'tree', branch: 'main' };
      const source = { client: 'cli', sessionId: 'manual' };
      const { generation } = store.getBindingHandle(scope, source);
      if (process.argv[3] === 'before') {
        const transaction = store.transaction.bind(store);
        store.transaction = fn => transaction(() => {
          const result = fn();
          process.kill(process.pid, 'SIGKILL');
          return result;
        });
      }
      store.recordCheck(scope, source, 'npm test', 'passed', {}, null, generation, 'crash-check');
      process.kill(process.pid, 'SIGKILL');
    `;
    const crash = (phase: string) => spawnSync(process.execPath, ['--import', loader, '--input-type=module', '-e', worker, module, home, phase]);
    expect(crash('before').signal).toBe('SIGKILL');
    store = new ContextMemoryStore(home);
    expect(store.observations(scope, task.id)).toHaveLength(0);
    store.close();
    expect(crash('after').signal).toBe('SIGKILL');
    store = new ContextMemoryStore(home);
    expect(store.observations(scope, task.id)).toHaveLength(1);
    const generation = store.getBindingHandle(scope, source)!.generation;
    expect(store.recordCheck(scope, source, 'npm test', 'passed', {}, null, generation, 'crash-check')).toBe(false);
  } finally { try { store.close(); } catch { /* Already closed. */ } rmSync(home, { recursive: true, force: true }); }
}, 20000);

it('rejects a check after a binding switches away and back', () => {
  const home = mkdtempSync(join(tmpdir(), 'check-rebind-'));
  const store = new ContextMemoryStore(home);
  try {
    const first = store.createTask(scope, { goal: 'First' }, source, null);
    const { generation } = store.getBindingHandle(scope, source)!;
    const second = store.createTask(scope, { goal: 'Second' }, { ...source, sessionId: 'other' }, null);
    store.bind(scope, second.id, source);
    store.bind(scope, first.id, source);
    expect(store.recordCheck(scope, source, 'npm test', 'passed', {}, null, generation)).toBe(false);
    expect(store.observations(scope, first.id)).toHaveLength(0);
    expect(store.observations(scope, second.id)).toHaveLength(0);
  } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
});
