import { expect, it } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ContextMemoryStore } from '../context-memory/store.js';
import { handleHook } from '../context-memory/hooks.js';
import { validateDelta } from '../context-memory/service.js';
import { enrollWorkspace, fingerprintFile, inspectWorkspace, safeRelativePath } from '../context-memory/workspace.js';

const source = { client: 'codex', sessionId: 'one' };
const scope = { repoId: 'repo', worktreeId: 'tree', branch: 'main' };
const secret = 'ghp_' + 'A'.repeat(32);
const otherSecret = 'ghp_' + 'B'.repeat(32);

it('rejects credential paths throughout capture and fingerprinting', () => {
  const root = mkdtempSync(join(tmpdir(), 'memory-path-privacy-'));
  const repo = join(root, 'repo');
  const home = join(root, 'home');
  let store: ContextMemoryStore | undefined;
  try {
    mkdirSync(repo);
    execFileSync('git', ['init', '-q', repo]);
    store = new ContextMemoryStore(home);
    for (const path of ['.npmrc', '.pypirc', '.netrc', '.envrc', '.ssh/id_rsa', 'config/credentials.json',
      '.aws/config', 'secrets.yaml', 'token.json', 'service-account.json', '.docker/config.json']) {
      expect(safeRelativePath(path), path).toBe(false);
      expect(() => fingerprintFile(repo, path)).toThrow('Invalid relative path');
      expect(() => inspectWorkspace(repo, [path])).toThrow('Invalid relative path');
      expect(() => validateDelta({ paths: [path] })).toThrow();
    }
    store.recordRecovery(scope, source, ['src/app.ts', '.npmrc', 'config/credentials.json']);
    const task = store.getBinding(scope, source)!;
    expect(store.observations(scope, task.id).map(o => o.payload.path)).toEqual(['src/app.ts']);
    expect(() => store!.createTask(scope, { goal: 'Unsafe', paths: ['.npmrc'] }, source, null)).toThrow('Invalid relative path');
    expect(() => store!.checkpoint(scope, task.id, task.revision, 'unsafe', {}, source, { '.npmrc': 'hash' })).toThrow('Invalid relative path');
    const workspace = enrollWorkspace(repo, home);
    const payload = { hook_event_name: 'PostToolUse', session_id: 'one', cwd: repo, tool_name: 'Edit' };
    handleHook('claude', 'PostToolUse', { ...payload, tool_input: { file_path: '.npmrc' } }, home);
    expect(store.listTasks(workspace)).toHaveLength(0);
    handleHook('claude', 'PostToolUse', { ...payload, tool_input: { file_path: 'src/app.ts' } }, home);
    expect(store.getRecovery(workspace, store.getBinding(workspace, { client: 'claude', sessionId: 'one' })!.id)).toEqual(['src/app.ts']);
  } finally { store?.close(); rmSync(root, { recursive: true, force: true }); }
});

it('keeps sensitive branch identities distinct without storing the raw names', () => {
  const root = mkdtempSync(join(tmpdir(), 'memory-branch-privacy-'));
  const home = join(root, 'home');
  const repo = join(root, 'repo');
  mkdirSync(repo);
  execFileSync('git', ['init', '-q', repo]);
  execFileSync('git', ['-C', repo, 'symbolic-ref', 'HEAD', 'refs/heads/feature/' + secret]);
  const store = new ContextMemoryStore(home);
  try {
    const workspace = inspectWorkspace(repo, [], home);
    expect(workspace.branch).not.toContain(secret);
    const firstScope = { ...scope, branch: 'feature/' + secret };
    const secondScope = { ...scope, branch: 'feature/' + otherSecret };
    const first = store.createTask(firstScope, { goal: 'First' }, source, null);
    store.recordRecovery(firstScope, source, ['src/app.ts'], 'edit');
    expect(store.getBinding(firstScope, source)?.id).toBe(first.id);
    expect(store.getBinding(secondScope, source)).toBeUndefined();
    store.createTask(secondScope, { goal: 'Second' }, source, null);
    expect(store.getBinding(firstScope, source)?.id).toBe(first.id);
    const db = new DatabaseSync(join(home, 'memory.sqlite'));
    try {
      const rows = ['tasks', 'bindings', 'revisions', 'observations', 'project_rules']
        .map(table => db.prepare('SELECT * FROM ' + table).all());
      expect(JSON.stringify(rows)).not.toMatch(new RegExp(secret + '|' + otherSecret));
    } finally { db.close(); }
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
});

it('serializes duplicate starts and requires explicit new for a different goal', async () => {
  const root = mkdtempSync(join(tmpdir(), 'memory-start-race-'));
  const store = new ContextMemoryStore(root);
  try {
    const worker = `
      import { ContextMemoryStore } from './src/context-memory/store.ts';
      const store = new ContextMemoryStore(process.argv[1]);
      const task = store.createTask({ repoId: 'repo', worktreeId: 'tree', branch: 'main' },
        { goal: 'Same goal' }, { client: 'codex', sessionId: 'one' }, null);
      console.log(task.id);
      store.close();
    `;
    const run = () => {
      const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', worker, root]);
      let output = '';
      child.stdout.on('data', data => { output += data; });
      return once(child, 'exit').then(([code]) => { expect(code).toBe(0); return output.trim(); });
    };
    const ids = await Promise.all([run(), run()]);
    expect(ids[0]).toBe(ids[1]);
    expect(store.listTasks(scope)).toHaveLength(1);
    expect(() => store.createTask(scope, { goal: 'Different goal' }, source, null)).toThrow(/--new/);
    expect(store.getBinding(scope, source)?.id).toBe(ids[0]);
    const fresh = store.createTask(scope, { goal: 'Different goal' }, source, null, true);
    expect(fresh.id).not.toBe(ids[0]);
    expect(store.listTasks(scope)).toHaveLength(2);
  } finally { store.close(); rmSync(root, { recursive: true, force: true }); }
}, 20000);
