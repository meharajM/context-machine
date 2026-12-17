import { afterEach, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ContextMemoryStore } from '../context-memory/store.js';
import { ContextMemoryService, renderBrief } from '../context-memory/service.js';
import { renderProjectRules } from '../context-memory/brief.js';

const scope = { repoId: 'repo', worktreeId: 'tree', branch: 'main' };
const source = { client: 'codex', sessionId: 'one' };
const other = { client: 'claude', sessionId: 'two' };
let root: string;
let store: ContextMemoryStore;
afterEach(() => { store?.close(); if (root) rmSync(root, { recursive: true, force: true }); });
function setup() {
  root = mkdtempSync(join(tmpdir(), 'decision-test-'));
  store = new ContextMemoryStore(root);
  const service = new ContextMemoryService(store);
  const task = service.start(scope, { goal: 'Fix retries', next: 'Use timestamps' }, source, {});
  return { service, task };
}

it('preserves corrections, rejects stale reviews and keeps pending choices out of guidance', () => {
  const { service, task } = setup();
  let saved = service.checkpoint(scope, task.id, 1, 'first', {}, source, {}, [{ topic: 'key', choice: 'Timestamps' }]);
  const first = saved.decisionHistory![0].id;
  saved = store.reviewDecision(scope, task.id, saved.revision, first, 'accept');
  saved = service.checkpoint(scope, task.id, saved.revision, 'second', {}, source, {},
    [{ topic: 'key', choice: 'Operation IDs', reason: 'Timestamp collisions', replaces: first }]);
  const second = saved.decisionHistory![1].id;
  expect(renderBrief(saved)).not.toContain('"next":"Use timestamps"');
  expect(() => store.reviewDecision(scope, task.id, 1, second, 'accept')).toThrow('Revision conflict');
  expect(() => store.reviewDecision(scope, task.id, saved.revision, second, 'accept')).toThrow('Decision requires conflict review');
  saved = store.reviewDecision(scope, task.id, saved.revision, second, 'override', [first]);
  expect(saved.decisionHistory!.map(d => d.status)).toEqual(['superseded', 'accepted']);
  expect(saved.snapshot.next).toBeNull();
  expect(renderBrief(saved)).toContain('Operation IDs');
  expect(renderBrief(saved)).not.toContain('Timestamps"');
  expect(() => service.checkpoint(scope, task.id, saved.revision, 'bad', {}, source, {},
    [{ topic: 'key', choice: 'Old', replaces: first }])).toThrow();
});

it('validates evidence and acknowledges only selected observations atomically', () => {
  const { service, task } = setup();
  store.recordRecovery(scope, source, ['src/retry.ts']);
  const [observation] = store.observations(scope, task.id);
  store.recordRecovery(scope, source, ['src/retry.ts']);
  const saved = service.checkpoint(scope, task.id, 1, 'propose', {}, source, {},
    [{ topic: 'key', choice: 'IDs', evidence: [observation.id] }], [observation.id]);
  expect(saved.decisionHistory![0].evidenceRecords![0].id).toBe(observation.id);
  expect(store.observations(scope, task.id)).toHaveLength(1);
  expect(() => service.checkpoint(scope, task.id, saved.revision, 'bad', {}, source, {},
    [{ topic: 'key', choice: 'Other', evidence: [observation.id] }])).toThrow();
  expect(() => service.checkpoint(scope, task.id, saved.revision, 'badack', {}, source, {}, [], [observation.id])).toThrow();
  expect(store.getTask(scope, task.id)?.revision).toBe(saved.revision);
});

it('shares project instructions across worktrees and reviews conflicts explicitly', () => {
  const { service, task } = setup();
  const first = service.checkpoint(scope, task.id, 1, 'instruction-1', {}, source, {},
    [{ kind: 'instruction', topic: 'database', choice: 'Use PostgreSQL' }]);
  const original = first.decisionHistory![0];
  expect(original.status).toBe('recorded');
  const otherScope = { ...scope, branch: 'feature', worktreeId: 'other-tree', worktreeName: 'feature-tree' };
  const otherTask = service.start(otherScope, { goal: 'Work on feature' }, other, {});
  const second = service.checkpoint(otherScope, otherTask.id, 1, 'instruction-2', {}, other, {},
    [{ kind: 'instruction', topic: 'database', choice: 'Use SQLite' }]);
  const proposed = second.decisionHistory![0];
  expect(proposed.status).toBe('proposed');
  expect(() => store.reviewDecision(otherScope, otherTask.id, second.revision, proposed.id, 'accept')).toThrow('Decision requires conflict review');
  expect(() => store.reviewDecision(otherScope, otherTask.id, second.revision, proposed.id, 'keep-both', [])).toThrow('Conflict changed');
  store.reviewDecision(otherScope, otherTask.id, second.revision, proposed.id, 'keep-both', [original.id]);
  const rules = store.projectRules(scope);
  expect(rules.map(d => d.status)).toEqual(['recorded', 'accepted']);
  const guidance = renderProjectRules(rules);
  expect(guidance).toContain('Use PostgreSQL');
  expect(guidance).toContain('Use SQLite');
  expect(guidance).toContain('feature-tree');
  expect(guidance).toContain('"conflict":true');
  const thirdTask = service.start(scope, { goal: 'Choose a database' }, source, {}, { newTask: true });
  const third = service.checkpoint(scope, thirdTask.id, 1, 'instruction-3', {}, source, {},
    [{ kind: 'instruction', topic: 'database', choice: 'Use MySQL' }]);
  store.reviewDecision(scope, thirdTask.id, third.revision, third.decisionHistory![0].id, 'override', [original.id, proposed.id]);
  expect(store.projectRules(scope).map(d => d.status)).toEqual(['superseded', 'superseded', 'accepted']);
});

it('retries the same request across filesystem changes without reapplying it', () => {
  const { service, task } = setup();
  const saved = service.checkpoint(scope, task.id, 1, 'once', { next: 'Test' }, source, { a: 'one' });
  expect(service.checkpoint(scope, task.id, 1, 'once', { next: 'Test' }, source, { a: 'two' }).revision).toBe(saved.revision);
  expect(() => service.checkpoint(scope, task.id, 1, 'once', { next: 'Other' }, source, {})).toThrow();
});

it('rejects sensitive filenames and forged proposal approval', () => {
  const { service, task } = setup();
  store.recordRecovery(scope, source, ['fixture@example.com', '.env', 'safe.ts']);
  expect(store.getRecovery(scope, task.id)).toEqual(['safe.ts']);
  expect(() => service.checkpoint(scope, task.id, 1, 'forged', {}, source, {},
    [{ topic: 'key', choice: 'IDs', status: 'accepted' }])).toThrow();
});

it('warns when pending evidence exceeds the capture limit', async () => {
  const { renderCurrentBrief } = await import('../context-memory/service.js');
  const { execFileSync } = await import('node:child_process');
  const { service, task } = setup();
  execFileSync('git', ['init', '-q', root]);
  for (let i = 0; i < 22; i++) store.recordRecovery(scope, source, Array.from({ length: 12 }, (_, j) => 'file' + j + '.ts'));
  const observations = store.observations(scope, task.id);
  expect(observations.length).toBeLessThanOrEqual(256);
  expect(observations.filter(o => o.kind === 'capture_incomplete')).toHaveLength(1);
  const brief = renderCurrentBrief(service.bound(scope, source)!, store, root);
  expect(brief).toContain('Capture incomplete');
  expect(brief).toContain('"incomplete":true');
});

it('migrates v2 recovery atomically and rolls back malformed recovery', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { task } = setup();
  store.close();
  const file = join(root, 'memory.sqlite');
  const db = new DatabaseSync(file);
  db.exec('DROP INDEX events_event; ALTER TABLE bindings DROP COLUMN generation; DROP TABLE project_rules; DROP INDEX tasks_project; ALTER TABLE tasks DROP COLUMN project; DROP TABLE observations; PRAGMA user_version=2;');
  db.prepare('INSERT INTO recovery(task,client,session,paths) VALUES(?,?,?,?)')
    .run(task.id, source.client, source.sessionId, 'invalid json');
  db.close();
  expect(() => new ContextMemoryStore(root)).toThrow();
  const repair = new DatabaseSync(file);
  expect(repair.prepare('PRAGMA user_version').get()?.user_version).toBe(2);
  expect(repair.prepare("SELECT name FROM sqlite_master WHERE name='observations'").get()).toBeUndefined();
  repair.prepare('UPDATE recovery SET paths=?').run(JSON.stringify(['src/retry.ts']));
  repair.close();
  store = new ContextMemoryStore(root);
  expect(store.getRecovery(scope, task.id)).toEqual(['src/retry.ts']);
});

it('keeps distinct check targets and marks results historical after an edit', async () => {
  const { execFileSync } = await import('node:child_process');
  const { writeFileSync } = await import('node:fs');
  const { inspectWorkspace } = await import('../context-memory/workspace.js');
  const { renderCurrentBrief } = await import('../context-memory/service.js');
  const { service, task } = setup();
  const repo = join(root, 'repo');
  const { mkdirSync } = await import('node:fs');
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'ignore' });
  git('init', '-q');
  writeFileSync(join(repo, 'retry.ts'), 'first');
  writeFileSync(join(repo, 'retry.test.ts'), 'retry test');
  writeFileSync(join(repo, 'logging.test.ts'), 'logging test');
  git('add', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '-qm', 'initial');
  const observed = inspectWorkspace(repo, ['retry.ts', 'retry.test.ts', 'logging.test.ts']);
  const saved = service.checkpoint(scope, task.id, 1, 'paths', { paths: ['retry.ts'] }, source, observed.fingerprint);
  const generation = store.getBindingHandle(scope, source)!.generation;
  store.recordCheck(scope, source, 'node --test retry.test.ts', 'failed', observed.fingerprint, observed.head, generation);
  store.recordCheck(scope, source, 'node --test logging.test.ts', 'passed', observed.fingerprint, observed.head, generation);
  expect(renderCurrentBrief(saved, store, repo)).toContain('tracked files unchanged');
  writeFileSync(join(repo, 'retry.ts'), 'second');
  const brief = renderCurrentBrief(saved, store, repo);
  expect(brief).toContain('retry.test.ts');
  expect(brief).toContain('logging.test.ts');
  expect(brief).toContain('historical or unknown');
  const ids = store.observations(scope, task.id).map(o => o.id);
  const ack = service.checkpoint(scope, task.id, saved.revision, 'ack', {}, source, observed.fingerprint, [], ids);
  expect(ack.checkEvidence).toHaveLength(2);
  expect(store.observations(scope, task.id)).toEqual([]);
  expect(renderCurrentBrief(ack, store, repo)).toContain('historical or unknown');
});
