import { expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ContextMemoryStore } from '../context-memory/store.js';
import * as workspace from '../context-memory/workspace.js';

it('observe-check reports a rebind during fingerprinting without saving a check', async () => {
  const home = mkdtempSync(join(tmpdir(), 'context-memory-cli-check-'));
  const store = new ContextMemoryStore(home);
  const scope = { repoId: 'repo', worktreeId: 'tree', branch: 'main' };
  const source = { client: 'cli', sessionId: 'manual' };
  const first = store.createTask(scope, { goal: 'First', paths: ['a.ts'] }, source, null);
  const second = store.createTask(scope, { goal: 'Second' }, { ...source, sessionId: 'other' }, null);
  const argv = process.argv;
  const mask = process.umask();
  try {
    vi.spyOn(workspace, 'assertEnrolled').mockImplementation(() => {});
    vi.spyOn(workspace, 'inspectWorkspace').mockImplementation((_cwd, paths) => {
      if (paths?.includes('a.ts')) store.bind(scope, second.id, source);
      return { ...scope, legacyRepoId: 'repo', repoName: 'repo', worktreeName: 'tree',
        head: null, root: home, fingerprint: {} };
    });
    vi.doMock('node:fs', async (load) => ({
      ...await load<typeof import('node:fs')>(),
      readSync: (_fd: number, buf: Buffer, offset: number) =>
        offset ? 0 : buf.write(JSON.stringify({ name: 'npm test', result: 'passed' })),
    }));
    process.argv = [...argv.slice(0, 2), 'observe-check'];
    vi.stubEnv('CONTEXT_MEMORY_HOME', home);
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    await import('../context-memory/cli.js');
    expect(log).toHaveBeenCalledWith('{"recorded":false}');
    expect(store.getBinding(scope, source)?.id).toBe(second.id);
    expect(store.observations(scope, first.id)).toHaveLength(0);
    expect(store.observations(scope, second.id)).toHaveLength(0);
  } finally {
    process.argv = argv;
    process.umask(mask);
    vi.doUnmock('node:fs');
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    store.close();
    rmSync(home, { recursive: true, force: true });
  }
});
