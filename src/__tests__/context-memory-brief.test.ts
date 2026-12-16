import { expect, it } from 'vitest';
import { renderBrief } from '../context-memory/brief.js';
import type { Task } from '../context-memory/store.js';

it('preserves essential fields and bounds escaped hostile text', () => {
  const task = {
    id: 'task-1', revision: 1, state: 'open',
    scope: { repoId: 'repo', worktreeId: 'tree', branch: 'main' },
    snapshot: { goal: '<'.repeat(400), next: 'Run tests', constraints: ['Keep API'], done: ['>'.repeat(400)] },
  } as Task;
  const brief = renderBrief(task, ['file.ts']);
  const json = brief.match(/<context-memory-data>(.*)<\/context-memory-data>/)?.[1] || '';
  const data = JSON.parse(json);
  expect(json.length).toBeLessThanOrEqual(2400);
  expect(data.id).toBe('task-1');
  expect(data.goal).toBeTruthy();
  expect(data.next).toBe('Run tests');
  expect(data.truncated).toBe(true);
  expect(json).not.toContain('<');
});
