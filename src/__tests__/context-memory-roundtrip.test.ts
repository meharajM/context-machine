import { afterEach, expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

test('a second process resumes private work in the same repository', () => {
  const root = mkdtempSync(join(tmpdir(), 'context-memory-roundtrip-'));
  roots.push(root);
  const repo = join(root, 'repo');
  mkdirSync(repo);
  execFileSync('git', ['init', '-q'], { cwd: repo });
  const run = (args: string[], input = '', cwd = repo) => execFileSync(
    process.execPath, ['--import', createRequire(join(process.cwd(), 'package.json')).resolve('tsx'), join(process.cwd(), 'src/context-memory/cli.ts'), ...args],
    { cwd, input, encoding: 'utf8', env: { ...process.env, CONTEXT_MEMORY_HOME: join(root, 'home') } },
  );
  run(['enroll']);
  const task = JSON.parse(run(['start', '--client', 'claude', '--session', 'a'], JSON.stringify({ goal: 'Fix retries' })));
  run(['checkpoint', '--client', 'claude', '--session', 'a'], JSON.stringify({
    id: task.id, revision: task.revision, eventId: 'e1', delta: { next: 'Run retry tests' },
    proposals: [{ topic: 'retry-key', choice: 'Use operation IDs', reason: 'Timestamps collide' }],
  }));
  const brief = run(['resume', '--client', 'codex', '--session', 'b', task.id]);
  expect(brief).toContain('Run retry tests');
  const history = JSON.parse(run(['history', task.id]));
  expect(history[0]).toMatchObject({ topic: 'retry-key', choice: 'Use operation IDs', status: 'proposed' });
  const matches = JSON.parse(run(['search'], JSON.stringify({ query: 'retries' })));
  expect(matches.map((item: { id: string }) => item.id)).toEqual([task.id]);
  expect(JSON.parse(run(['list'])).every((item: object) => !('snapshot' in item))).toBe(true);
});
