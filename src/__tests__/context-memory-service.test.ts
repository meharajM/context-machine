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
