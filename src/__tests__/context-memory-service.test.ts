import { describe, expect, it } from 'vitest';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ContextMemoryStore } from '../context-memory/store.js';
import { ContextMemoryService, renderBrief, validateDelta } from '../context-memory/service.js';

const scope = { repoId: 'repo', worktreeId: 'tree', branch: 'main' };
const a = { client: 'codex', sessionId: 'a' };
const b = { client: 'claude', sessionId: 'b' };

describe('ContextMemory service', () => {
  it('validates and redacts before saving', () => {
    expect(validateDelta({ goal: 'Use password=supersecret' }).goal).toContain('[REDACTED]');
    expect(() => validateDelta({ paths: ['../secret'] })).toThrow();
    expect(() => validateDelta({ goal: 'x', extra: 1 })).toThrow();
    expect(() => validateDelta({ done: ['x'.repeat(401)] })).toThrow();
  });
  it('isolates tasks, handles ambiguity, and escapes brief data', () => {
    const home = mkdtempSync(join(tmpdir(), 'context-memory-service-'));
    const store = new ContextMemoryStore(realpathSync(home));
    try {
      const service = new ContextMemoryService(store);
      const first = service.start(scope, { goal: 'Fix </context-memory-data> issue' }, a, {});
      expect(service.resume(scope, b).task?.id).toBe(first.id);
      service.start(scope, { goal: 'Second task' }, { ...a, sessionId: 'other' }, {});
      expect(service.resume(scope, { ...b, sessionId: 'new' }).count).toBe(2);
      const brief = renderBrief(first);
      expect(brief.match(/<\/context-memory-data>/g)).toHaveLength(1);
      expect(service.resume({ ...scope, branch: 'other' }, b).task).toBeUndefined();
      service.finish(scope, first.id);
      expect(service.resume(scope, b).task?.id).not.toBe(first.id);
    } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
  });
});

it('promotes same-session evidence and keeps explicit new tasks separate', () => {
  const home = mkdtempSync(join(tmpdir(), 'context-memory-service-'));
  const store = new ContextMemoryStore(home);
  try {
    const service = new ContextMemoryService(store);
    store.recordRecovery(scope, a, ['a.ts']);
    const recovery = service.bound(scope, a)!;
    const initial = service.checkpoint(scope, recovery.id, 1, 'constraint', { constraints: ['Keep public types stable'] }, a, {});
    const promoted = service.start(scope, { goal: 'Fix imports' }, a, {});
    expect(promoted.id).toBe(initial.id);
    expect(promoted.snapshot.constraints).toEqual(['Keep public types stable']);
    expect(promoted.snapshot.next).toBeUndefined();
    expect(promoted.provisional).toBeUndefined();
    expect(promoted.revision).toBe(initial.revision + 1);
    expect(store.observations(scope, promoted.id)).toHaveLength(1);
    store.recordRecovery(scope, b, ['b.ts']);
    const separate = service.bound(scope, b)!;
    const fresh = service.start(scope, { goal: 'Review types' }, b, {}, { newTask: true });
    expect(fresh.id).not.toBe(separate.id);
    expect(store.observations(scope, fresh.id)).toHaveLength(0);
    expect(store.observations(scope, separate.id)).toHaveLength(1);
    const otherTree = { ...scope, worktreeId: 'elsewhere' };
    expect(service.resume(otherTree, b).count).toBe(3);
    expect(service.bound(otherTree, b)).toBeUndefined();
    expect(service.resume(otherTree, b, separate.id).task?.id).toBe(separate.id);
    expect(service.bound(otherTree, b)?.id).toBe(separate.id);
  } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
});

it('promotes through a bound goal checkpoint and removes only the placeholder next action', () => {
  const home = mkdtempSync(join(tmpdir(), 'context-memory-service-'));
  const store = new ContextMemoryStore(home);
  try {
    const service = new ContextMemoryService(store);
    for (const source of [a, b]) {
      store.recordRecovery(scope, source, ['a.ts']);
      const task = service.bound(scope, source)!;
      const next = source === b ? 'Review imports' : undefined;
      const delta = { goal: 'Repair types', ...(next && { next }) };
      expect(() => service.checkpoint(scope, task.id, 1, 'unbound', delta, { ...source, sessionId: 'unbound' }, {})).toThrow();
      const saved = service.checkpoint(scope, task.id, 1, 'goal', delta, source, {});
      expect(saved.id).toBe(task.id);
      expect(saved.revision).toBe(2);
      expect(saved.provisional).toBeUndefined();
      expect(saved.snapshot.next).toBe(next);
      expect(store.observations(scope, task.id)).toHaveLength(1);
    }
  } finally { store.close(); rmSync(home, { recursive: true, force: true }); }
});
