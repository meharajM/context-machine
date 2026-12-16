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
