import { expect, test } from 'vitest';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('an interrupted writer leaves recoverable evidence for a fresh session', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'context-memory-interruption-')));
  const repo = join(root, 'repo');
  const cli = join(process.cwd(), 'src/context-memory/cli.ts');
  const loader = createRequire(join(process.cwd(), 'package.json')).resolve('tsx');
  const env = { ...process.env, CONTEXT_MEMORY_HOME: join(root, 'private') };
  const run = (args: string[], input?: unknown) => execFileSync(process.execPath, ['--import', loader, cli, ...args], {
    cwd: repo, env, encoding: 'utf8', input: input === undefined ? undefined : JSON.stringify(input),
  });
  let worker: ReturnType<typeof spawn> | undefined;
  try {
    mkdirSync(repo);
    execFileSync('git', ['init', '-q'], { cwd: repo });
    writeFileSync(join(repo, 'retry.ts'), 'old');
    run(['enroll']);
    run(['start', '--client', 'codex', '--session', 'old'], {
      goal: 'Fix retry handling', next: 'Run retry tests', paths: ['retry.ts'],
    });
    const code = `
      const { writeFileSync } = require('node:fs');
      const { execFileSync } = require('node:child_process');
      const { loader, cli, repo } = JSON.parse(process.argv[1]);
      writeFileSync('retry.ts', 'changed');
      execFileSync(process.execPath, ['--import', loader, cli, 'hook', 'codex', 'PostToolUse'], {
        input: JSON.stringify({ hook_event_name: 'PostToolUse', session_id: 'old', cwd: repo,
          tool_name: 'Edit', tool_input: { file_path: 'retry.ts' } })
      });
      process.stdout.write('ready');
      setInterval(() => {}, 10000);
    `;
    worker = spawn(process.execPath, ['-e', code, JSON.stringify({ loader, cli, repo })], { cwd: repo, env });
    await new Promise<void>((resolve, reject) => {
      worker!.stdout!.once('data', () => resolve());
      worker!.once('error', reject);
      worker!.once('exit', () => reject(new Error('Writer exited before reporting its edit')));
    });
    const exited = once(worker, 'exit');
    worker.kill('SIGKILL');
    const [, signal] = await exited;
    expect(signal).toBe('SIGKILL');
    const result = run(['hook', 'codex', 'UserPromptSubmit'], {
      hook_event_name: 'UserPromptSubmit', session_id: 'fresh', cwd: repo, prompt: 'Continue where I left off.',
    });
    expect(result).toContain('Fix retry handling');
    expect(result).toContain('Unverified change: retry.ts');
    const fresh = JSON.parse(run(['start', '--new', '--client', 'codex', '--session', 'fresh'], { goal: 'Separate task' }));
    expect(run(['preview', fresh.id])).toContain('Separate task');
    expect(run(['preview', fresh.id])).not.toContain('retry.ts');
  } finally {
    if (worker && worker.exitCode === null && worker.signalCode === null) worker.kill('SIGKILL');
    rmSync(root, { recursive: true, force: true });
  }
}, 20000);
