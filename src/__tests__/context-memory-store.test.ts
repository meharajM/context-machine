import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ContextMemoryStore } from '../context-memory/store.js';

const scope = { repoId: 'repo', worktreeId: 'tree', branch: 'main' };
const source = { client: 'codex', sessionId: 'one' };
const other = { client: 'claude', sessionId: 'two' };
let root: string;
let store: ContextMemoryStore | undefined;

afterEach(() => {
  store?.close();
  store = undefined;
  if (root) rmSync(root, { recursive: true, force: true });
});

describe('ContextMemoryStore', () => {
  it('persists scoped bindings and rejects stale or conflicting writes', () => {
    root = mkdtempSync(join(tmpdir(), 'context-memory-store-'));
    const home = join(root, 'home');
    store = new ContextMemoryStore(home);
    const task = store.createTask(scope, { goal: 'Fix retries' }, source, null);
    expect(store.getBinding(scope, source)?.id).toBe(task.id);
    store.bind(scope, task.id, other);
    const updated = store.checkpoint(scope, task.id, 1, 'event-1', { next: 'Test retry' }, other, null);
    expect(updated.revision).toBe(2);
    expect(store.checkpoint(scope, task.id, 1, 'event-1', { next: 'Test retry' }, other, null).revision).toBe(2);
    expect(() => store!.checkpoint(scope, task.id, 2, 'event-1', { next: 'Different' }, other, null)).toThrow('Event ID conflict');
    expect(() => store!.checkpoint(scope, task.id, 1, 'event-2', { next: 'Stale' }, source, null)).toThrow('Revision conflict');
    expect(store.getTask({ ...scope, branch: 'other' }, task.id)?.id).toBe(task.id);
    expect(store.getTask({ ...scope, worktreeId: 'other' }, task.id)?.id).toBe(task.id);
    expect(store.getBinding({ ...scope, branch: 'other' }, source)).toBeUndefined();
    expect(store.getTask({ ...scope, repoId: 'other' }, task.id)).toBeUndefined();
    store.close();
    store = new ContextMemoryStore(home);
    expect(store.getBinding(scope, other)?.snapshot.next).toBe('Test retry');
    expect(store.finish(scope, task.id).state).toBe('finished');
    expect(() => store!.checkpoint(scope, task.id, 3, 'event-3', {}, source, null)).toThrow('Task is finished');
    store.forget(scope, task.id);
    expect(store.getBinding(scope, source)).toBeUndefined();
    expect(store.getBinding(scope, other)).toBeUndefined();
    expect(store.listTasks(scope)).toEqual([]);
  });

  it('uses private storage and rejects symlinked homes', () => {
    root = mkdtempSync(join(tmpdir(), 'context-memory-store-'));
    const home = join(root, 'home');
    store = new ContextMemoryStore(home);
    expect(statSync(join(home, 'memory.sqlite')).mode & 0o077).toBe(0);
    symlinkSync(home, join(root, 'link'));
    expect(() => new ContextMemoryStore(join(root, 'link'))).toThrow();
  });
});

it('captures unbound edits as evidence with stable native event IDs', () => {
  root = mkdtempSync(join(tmpdir(), 'context-memory-store-'));
  store = new ContextMemoryStore(root);
  store.recordRecovery(scope, source, ['a.ts', '.env'], 'native/raw-one');
  const task = store.getBinding(scope, source)!;
  expect(task.provisional).toBe(true);
  expect(task.snapshot).toEqual({ goal: 'Goal not captured yet', next: 'Inspect the changed files and ask the user what goal to save.' });
  store.recordRecovery(scope, source, ['a.ts'], 'native/raw-one');
  store.recordRecovery(scope, source, ['a.ts'], 'native/raw-two');
  const observations = store.observations(scope, task.id);
  expect(observations).toHaveLength(2);
  expect(observations.map(o => o.payload.path)).toEqual(['a.ts', 'a.ts']);
  expect(new Set(observations.map(o => o.id)).size).toBe(2);
  expect(JSON.stringify(observations)).not.toContain('native/raw');
});

it('rejects a stale check after another connection rebinds away and back', () => {
  root = mkdtempSync(join(tmpdir(), 'context-memory-store-'));
  store = new ContextMemoryStore(root);
  const first = store.createTask(scope, { goal: 'First' }, source, null);
  const before = store.getBindingHandle(scope, source)!;
  const writer = new ContextMemoryStore(root);
  try {
    const second = writer.createTask(scope, { goal: 'Second' }, source, null, true);
    writer.bind(scope, first.id, source);
    expect(store.recordCheck(scope, source, 'npm test', 'passed', {}, null, before.generation)).toBe(false);
    expect(store.observations(scope, second.id)).toHaveLength(0);
    expect(store.observations(scope, first.id)).toHaveLength(0);
    const current = store.getBindingHandle(scope, source)!;
    expect(current.generation).not.toBe(before.generation);
    expect(store.recordCheck(scope, source, 'npm test', 'failed', {}, null, current.generation)).toBe(true);
    expect(store.observations(scope, first.id)).toHaveLength(1);
    writer.finish(scope, first.id);
    expect(store.recordCheck(scope, source, 'npm test', 'passed', {}, null, current.generation)).toBe(false);
    expect(store.observations(scope, first.id)).toHaveLength(1);
  } finally { writer.close(); }
});

it('preserves v4 tasks, decisions, bindings and observations when assigning generations', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  root = mkdtempSync(join(tmpdir(), 'context-memory-store-'));
  store = new ContextMemoryStore(root);
  const task = store.createTask(scope, { goal: 'Repair types' }, source, null);
  store.bind(scope, task.id, other);
  store.recordRecovery(scope, source, ['a.ts']);
  const saved = store.checkpoint(scope, task.id, 1, 'decision', {}, source, null,
    [{ topic: 'Types', choice: 'Use inference' }]);
  const observations = store.observations(scope, task.id);
  store.close();
  store = undefined;
  const db = new DatabaseSync(join(root, 'memory.sqlite'));
  db.exec('DROP INDEX events_event; ALTER TABLE bindings DROP COLUMN generation; PRAGMA user_version=4');
  db.close();
  store = new ContextMemoryStore(root);
  expect(store.getTask(scope, task.id)).toEqual(saved);
  expect(store.projectRules(scope)).toEqual(saved.decisionHistory);
  expect(store.observations(scope, task.id)).toEqual(observations);
  const handles = [source, other].map(s => store!.getBindingHandle(scope, s)!);
  for (const handle of handles) {
    expect(handle.task.id).toBe(task.id);
    expect(handle.generation).toMatch(/^[0-9a-f-]{36}$/);
  }
  expect(handles[0].generation).not.toBe(handles[1].generation);
});

it('serializes independent recovery writers into one provisional task', async () => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  root = mkdtempSync(join(tmpdir(), 'context-memory-store-'));
  store = new ContextMemoryStore(root);
  const writer = `
    import { ContextMemoryStore } from './src/context-memory/store.ts';
    const [home, event] = process.argv.slice(1);
    const store = new ContextMemoryStore(home);
    const scope = { repoId: 'repo', worktreeId: 'tree', branch: 'main' };
    const source = { client: 'codex', sessionId: 'one' };
    store.recordRecovery(scope, source, ['a.ts'], 'shared');
    store.recordRecovery(scope, source, ['a.ts'], event);
    store.close();
  `;
  await Promise.all(['first', 'second'].map(event =>
    promisify(execFile)(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', writer, root, event])));
  const tasks = store.listTasks(scope);
  expect(tasks).toHaveLength(1);
  expect(store.getBinding(scope, source)?.id).toBe(tasks[0].id);
  expect(store.observations(scope, tasks[0].id)).toHaveLength(3);
});

it('rolls back recovery and checkpoint failures without losing pending evidence', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  root = mkdtempSync(join(tmpdir(), 'context-memory-store-'));
  store = new ContextMemoryStore(root);
  const db = new DatabaseSync(join(root, 'memory.sqlite'));
  try {
    db.exec("CREATE TRIGGER fail_insert BEFORE INSERT ON observations BEGIN SELECT RAISE(ABORT,'interrupted'); END");
    expect(() => store!.recordRecovery(scope, source, ['a.ts'])).toThrow('interrupted');
    expect(store.listTasks(scope)).toHaveLength(0);
    expect(store.getBinding(scope, source)).toBeUndefined();
    db.exec('DROP TRIGGER fail_insert');
    store.recordRecovery(scope, source, ['a.ts']);
    const task = store.getBinding(scope, source)!;
    const observations = store.observations(scope, task.id);
    const ids = observations.map(o => o.id);
    store.checkpoint(scope, task.id, 1, 'unrelated', { blocker: 'Review' }, source, null);
    expect(() => store!.checkpoint(scope, task.id, 1, 'stale', {}, source, null, [], ids)).toThrow('Revision conflict');
    expect(() => store!.checkpoint(scope, task.id, 2, 'interrupted', {}, source, null, [], [...ids, 'missing'])).toThrow('Observation unavailable');
    expect(store.observations(scope, task.id)).toEqual(observations);
    expect(store.getTask(scope, task.id)?.revision).toBe(2);
    store.finish(scope, task.id);
    expect(store.observations(scope, task.id)).toEqual(observations);
    store.recordRecovery(scope, source, ['b.ts']);
    const next = store.getBinding(scope, source)!;
    expect(next.id).not.toBe(task.id);
    expect(store.observations(scope, next.id)).toHaveLength(1);
    store.forget(scope, task.id);
    expect(db.prepare('SELECT count(*) AS n FROM observations WHERE task=?').get(task.id)?.n).toBe(0);
    expect(store.getBinding(scope, source)?.id).toBe(next.id);
  } finally { db.close(); }
});

it('keeps acknowledged native edit and check deliveries idempotent until forget', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  root = mkdtempSync(join(tmpdir(), 'context-memory-store-'));
  store = new ContextMemoryStore(root);
  const native = 'native/private/id';
  const editReceipt = store.recordRecovery(scope, source, ['a.ts'], native)!;
  const { task, generation } = store.getBindingHandle(scope, source)!;
  expect(editReceipt).toEqual({ id: task.id, revision: task.revision });
  expect(store.recordCheckReceipt(scope, source, 'npm test', 'passed', {}, null, generation, native)).toEqual(editReceipt);
  expect(store.recordCheck(scope, source, 'npm test', 'passed', {}, null, generation, native)).toBe(false);
  const ids = store.observations(scope, task.id).map(o => o.id);
  expect(ids).toHaveLength(2);
  store.checkpoint(scope, task.id, 1, 'ack', {}, source, null, [], ids);
  store.recordRecovery(scope, source, ['a.ts'], native);
  expect(store.recordCheck(scope, source, 'npm test', 'passed', {}, null, generation, native)).toBe(false);
  expect(store.observations(scope, task.id)).toHaveLength(0);
  store.forget(scope, task.id);
  const db = new DatabaseSync(join(root, 'memory.sqlite'));
  try { expect(db.prepare('SELECT count(*) AS n FROM events WHERE task=?').get(task.id)?.n).toBe(0); }
  finally { db.close(); }
  store.recordRecovery(scope, source, ['a.ts'], native);
  const next = store.getBindingHandle(scope, source)!;
  expect(next.task.id).not.toBe(task.id);
  expect(store.observations(scope, next.task.id)).toHaveLength(1);
});

it('keeps recovery receipts stable when a checkout adopts its remote identity', () => {
  root = mkdtempSync(join(tmpdir(), 'context-memory-store-'));
  store = new ContextMemoryStore(root);
  store.recordRecovery(scope, source, ['a.ts'], 'edit-1');
  const task = store.getBinding(scope, source)!;
  const ids = store.observations(scope, task.id).map(o => o.id);
  const remote = { ...scope, repoId: 'remote' };
  store.adoptRepo(scope.repoId, remote.repoId, 'project');
  store.recordRecovery(remote, source, ['a.ts'], 'edit-1');
  expect(store.observations(remote, task.id)).toHaveLength(1);
  store.checkpoint(remote, task.id, 1, 'ack', {}, source, null, [], ids);
  store.recordRecovery(remote, source, ['a.ts'], 'edit-1');
  expect(store.observations(remote, task.id)).toHaveLength(0);
});

it('keeps the recovery action until a real goal is supplied', () => {
  root = mkdtempSync(join(tmpdir(), 'context-memory-store-'));
  store = new ContextMemoryStore(root);
  store.recordRecovery(scope, source, ['a.ts']);
  const task = store.getBinding(scope, source)!;
  for (const next of [null, 'Publish']) {
    const saved = store.checkpoint(scope, task.id, store.getTask(scope, task.id)!.revision,
      next === null ? 'clear' : 'replace', { next }, source, null);
    expect(saved.provisional).toBe(true);
    expect(saved.snapshot.next).toBe('Inspect the changed files and ask the user what goal to save.');
  }
});

it('pauses ambiguous capture across connections until selection or a new task', () => {
  root = mkdtempSync(join(tmpdir(), 'context-memory-store-'));
  store = new ContextMemoryStore(root);
  const first = store.createTask(scope, { goal: 'First' }, source, null);
  const second = store.createTask(scope, { goal: 'Second' }, other, null);
  const fresh = { client: 'codex', sessionId: 'fresh' };
  expect(store.resume(scope, fresh).choices).toHaveLength(2);
  const writer = new ContextMemoryStore(root);
  try {
    writer.recordRecovery(scope, fresh, ['ignored.ts'], 'ambiguous');
    expect(writer.getBinding(scope, fresh)).toBeUndefined();
    expect(writer.observations(scope, first.id)).toHaveLength(0);
    expect(writer.observations(scope, second.id)).toHaveLength(0);
    writer.resume(scope, fresh, first.id);
    writer.recordRecovery(scope, fresh, ['selected.ts'], 'selected');
    expect(writer.observations(scope, first.id)).toHaveLength(1);
    writer.resetBinding(scope, fresh);
    writer.recordRecovery(scope, fresh, ['new.ts'], 'new');
    expect(writer.getBinding(scope, fresh)?.provisional).toBe(true);
    expect(writer.getBinding(scope, fresh)?.id).not.toBe(first.id);
  } finally { writer.close(); }
});

it('does not reset a new binding when a new-task request is replayed', () => {
  root = mkdtempSync(join(tmpdir(), 'context-memory-store-'));
  store = new ContextMemoryStore(root);
  store.createTask(scope, { goal: 'Previous' }, source, null);
  const request = 'a'.repeat(64);
  store.resetBinding(scope, source, request);
  store.recordRecovery(scope, source, ['a.ts'], 'first');
  const task = store.getBinding(scope, source)!;
  store.resetBinding(scope, source, request);
  store.recordRecovery(scope, source, ['b.ts'], 'second');
  expect(store.getBinding(scope, source)?.id).toBe(task.id);
  expect(store.getRecovery(scope, task.id)).toEqual(['a.ts', 'b.ts']);
  expect(store.listTasks(scope)).toHaveLength(2);
});
