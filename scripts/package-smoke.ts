import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile, execFileSync } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { isolatedMcpEnvironment } from './lib/isolated-mcp.js';

import {
  getNodeBinPath,
  RawMcpClient,
  runRawSmokeWorkflow,
} from './lib/raw-mcp.js';

const execFileAsync = promisify(execFile);

interface NpmPackEntry {
  filename?: string;
}

async function main() {
  const cwd = process.cwd();
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'contextengine-package-'));
  let tarballPath = '';

  try {
    tarballPath = await packRepository(cwd);
    await execNpm(['init', '-y'], tmpDir);
    await execNpm(['install', tarballPath], tmpDir);
    await smokeReadOnlyMcp(tmpDir);

    const client = new RawMcpClient({
      command: getNodeBinPath(tmpDir, 'contextengine-mcp'),
      args: ['--root', path.join(tmpDir, 'context-root')],
      cwd: tmpDir,
      env: isolatedMcpEnvironment(tmpDir),
      stderr: 'pipe',
      shell: process.platform === 'win32',
    });

    try {
      await client.start();
      const result = await runRawSmokeWorkflow(client, {
        project: 'PackageSmoke',
        noteText: 'package-smoke',
        patchSessionId: 'package-smoke-session',
        loopSessionId: 'package-smoke-loop',
      });

      console.log(`Packed artifact: ${path.basename(tarballPath)}`);
      console.log(`Tools: ${result.toolNames.length}`);
      console.log(`Resource templates: ${result.resourceTemplates.join(', ')}`);
      console.log(`Context resource bytes: ${result.contextText.length}`);
      console.log(`Loop resource bytes: ${result.loopText.length}`);
    } finally {
      await client.close();
    }
    await smokePackedCli(cwd, tmpDir);
  } finally {
    if (tarballPath) {
      await fs.rm(tarballPath, { force: true });
    }
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
}

async function smokeReadOnlyMcp(tmpDir: string) {
  const home = path.join(tmpDir, 'readonly-home');
  const root = path.join(tmpDir, 'readonly-memory');
  const project = path.join(root, 'projects', 'Smoke');
  const old = path.join(home, '.agent-loop-mcp');
  const bin = path.join(tmpDir, 'readonly-bin');
  await fs.mkdir(path.join(project, 'topics'), { recursive: true });
  await fs.mkdir(old, { recursive: true });
  await fs.mkdir(bin);
  await fs.writeFile(path.join(project, 'context.md'), '---\nproject: Smoke\ncreated: "2026-01-01"\nupdated: "2026-01-01"\nversion: 1\n---\nneedle in context\n');
  await fs.writeFile(path.join(project, 'topics', 'archive.md'), 'needle in archive\n');
  await fs.writeFile(path.join(old, 'legacy.md'), 'legacy session');
  if (process.platform !== 'win32') {
    await fs.writeFile(path.join(bin, 'git'), '#!/bin/sh\necho called > "$HOME/git-called"\nexit 1\n', { mode: 0o755 });
  }
  const before = await fileSnapshot(root);
  const client = new RawMcpClient({
    command: getNodeBinPath(tmpDir, 'contextengine-mcp'), args: ['--root', root], cwd: tmpDir, stderr: 'pipe',
    shell: process.platform === 'win32',
    env: { ...isolatedMcpEnvironment(home), PATH: bin + path.delimiter + process.env.PATH,
      CONTEXT_ENGINE_SYNC_MODE: 'git', CONTEXT_ENGINE_GIT_REPO: 'file:///nonexistent-context-engine-test' },
  });
  try {
    await client.start();
    const { tools } = await client.listTools();
    assert.equal(tools.find(tool => tool.name === 'search_context_topics')?.annotations?.readOnlyHint, true);
    assert.ok(tools.filter(tool => tool.name !== 'search_context_topics').every(tool => tool.annotations?.readOnlyHint !== true));
    const hit = await client.callToolText('search_context_topics', { project: 'Smoke', query: 'needle' });
    assert.match(hit, /needle in context/);
    assert.match(hit, /needle in archive/);
    assert.match(await client.callToolText('search_context_topics', { project: 'Smoke', query: 'absent' }), /No results/);
    assert.equal((await client.callTool('search_context_topics', { project: 'Missing', query: 'needle' })).isError, true);
    assert.deepEqual(await fileSnapshot(root), before);
    assert.deepEqual(await fs.readdir(old), ['legacy.md']);
    await assert.rejects(fs.access(path.join(home, 'git-called')), { code: 'ENOENT' });
    const canary = path.join(home, 'executed');
    const unsafe = path.join(root, 'projects', 'Unsafe');
    await fs.mkdir(unsafe);
    await fs.writeFile(path.join(unsafe, 'context.md'), `---js\n({project:'Unsafe',created:'x',updated:'x',version:1,evil:require('fs').writeFileSync(${JSON.stringify(canary)},'executed')})\n---\nneedle\n`);
    assert.equal((await client.callTool('search_context_topics', { project: 'Unsafe', query: 'needle' })).isError, true);
    await assert.rejects(fs.access(canary), { code: 'ENOENT' });
  } finally { await client.close(); }
  console.log('Packed MCP: read-only annotation, hit, miss, missing context, no migration or sync');
}

async function fileSnapshot(root: string): Promise<string[]> {
  const entries: string[] = [];
  async function walk(dir: string) {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      const relative = path.relative(root, file);
      if (entry.isDirectory()) { entries.push(relative + '/'); await walk(file); }
      else entries.push(relative + ':' + (await fs.readFile(file)).toString('base64'));
    }
  }
  await walk(root);
  return entries.sort();
}

async function smokePackedCli(cwd: string, tmpDir: string) {
  const root = path.join(tmpDir, 'context-machine-cli');
  const home = path.join(root, 'home');
  const repo = path.join(root, 'project');
  await fs.mkdir(home, { recursive: true, mode: 0o700 });
  await fs.mkdir(repo);
  const env = { ...isolatedMcpEnvironment(home), CONTEXT_MEMORY_HOME: path.join(home, 'memory') };
  execFileSync('git', ['init', '-q'], { cwd: repo, env });
  const { stdout } = await execNpm(['pack', '--json', '--pack-destination', root],
    path.join(cwd, 'packages/context-machine-cli'));
  const [{ filename }] = JSON.parse(stdout) as NpmPackEntry[];
  assert.ok(filename);
  await execFileAsync('npm', ['install', path.join(root, filename)], { cwd: tmpDir, env });
  const pkg = path.join(tmpDir, 'node_modules', '@mhrj', 'context-machine');
  const mcp = path.join(tmpDir, 'node_modules', '@mhrj', 'contextengine-mcp', 'package.json');
  assert.equal(JSON.parse(await fs.readFile(mcp, 'utf8')).version, '0.1.5');
  assert.equal(JSON.parse(await fs.readFile(path.join(pkg, 'package.json'), 'utf8')).dependencies['@mhrj/contextengine-mcp'], '0.1.5');
  const launcher = path.join(pkg, 'dist/build/context-memory/cli.js');
  const setup = ['setup', '--client', 'opencode', '--project'];
  const doctor = ['doctor', '--client', 'opencode', '--project'];
  const dryDoctor = [...doctor, '--dry-run'];
  const run = (cli: string, args: string[], input?: object) =>
    execFileSync(process.execPath, [cli, ...args], { cwd: repo, env, encoding: 'utf8',
      input: input && JSON.stringify(input), stdio: ['pipe', 'pipe', 'pipe'] });
  const runtimeBase = path.join(home, '.context-machine-cli');
  run(launcher, dryDoctor);
  await assert.rejects(fs.access(runtimeBase), { code: 'ENOENT' });
  run(launcher, ['enroll']);
  run(launcher, setup);
  assert.deepEqual(JSON.parse(run(launcher, setup)), { memory: [], bundled: [] });
  const config = path.join(repo, 'opencode.jsonc');
  assert.match(await fs.readFile(config, 'utf8'), /@mhrj\/contextengine-mcp@0\.1\.5/);
  const command = JSON.parse(await fs.readFile(config, 'utf8')).mcp.servers.contextengine.command as string[];
  const configuredMcp = new RawMcpClient({ command: command[0], args: [...command.slice(1), '--root', path.join(root, 'mcp-memory')],
    cwd: repo, env: { ...env, npm_config_offline: 'true' }, stderr: 'pipe', shell: process.platform === 'win32' });
  try {
    await configuredMcp.start();
    const { tools } = await configuredMcp.listTools();
    assert.equal(tools.find(tool => tool.name === 'search_context_topics')?.annotations?.readOnlyHint, true);
  } finally { await configuredMcp.close(); }

  const runtimes = await fs.readdir(runtimeBase);
  assert.equal(runtimes.length, 1);
  const cli = path.join(runtimeBase, runtimes[0], 'build/context-memory/cli.js');
  const redactor = path.join(path.dirname(cli), 'redact.js');
  const plugin = path.join(repo, '.opencode/plugins/context-machine-memory.js');
  const original = await fs.readFile(plugin, 'utf8');
  assert.equal(JSON.parse(run(launcher, doctor)).memory.ok, true);
  assert.equal(JSON.parse(run(launcher, dryDoctor)).memory.ok, true);

  const companion = await fs.readFile(redactor);
  const runtimeManifest = path.resolve(path.dirname(cli), '../../package.json');
  const originalManifest = await fs.readFile(runtimeManifest, 'utf8');
  await fs.writeFile(redactor, 'export const redactText = text => text;');
  assert.throws(() => run(launcher, doctor), /Invalid runtime redactor/);
  assert.throws(() => run(cli, doctor), /Invalid runtime redactor/);
  assert.throws(() => run(cli, dryDoctor), /Invalid runtime redactor/);
  await fs.writeFile(redactor, companion);
  await fs.unlink(redactor);
  assert.throws(() => run(launcher, doctor), /Missing runtime redactor/);
  assert.throws(() => run(launcher, dryDoctor), /Missing runtime redactor/);
  assert.throws(() => run(cli, dryDoctor), /Missing runtime redactor/);
  await fs.writeFile(redactor, companion);

  await fs.writeFile(plugin, original + '// User edit\n');
  assert.throws(() => run(launcher, setup));
  assert.equal(await fs.readFile(plugin, 'utf8'), original + '// User edit\n');

  await fs.rm(pkg, { recursive: true });
  await fs.unlink(path.join(root, filename));
  const session = ['--client', 'opencode', '--session', 'package-smoke'];
  const { id } = JSON.parse(run(cli, ['start', ...session], { goal: 'Observe packed CLI edits' }));
  const emitTools = async (safePath: string) => execFileAsync(process.execPath, [
    '--input-type=module', '-e', `
    const { default: plugin } = await import(${JSON.stringify(pathToFileURL(plugin).href)});
    const assert = (await import('node:assert/strict')).default;
    const hooks = {};
    const hook = async (name, handler) => { hooks[name] = handler; };
    await plugin.setup({
      location: { directory: process.cwd() },
      session: { hook, get: async ({ sessionID }) => ({ id: sessionID, parentID: sessionID === 'child' ? 'package-smoke' : undefined }), create: async () => ({ id: 'helper' }), prompt: async () => {} },
      permission: { assert: async () => {} },
      tool: { hook },
    });
    const patch = { id: 'patch-1', result: {},
      sessionID: 'package-smoke', status: 'completed', tool: 'patch',
      input: { patchText: [
        '*** Begin Patch', '*** Update File: ' + process.argv[1], '*** Update File: .env.local',
        '*** Update File: keys/client.pem', '*** Update File: /outside/private.ts',
        '*** Update File: C:/Users/name/private.ts',
        '*** Update File: src/sk-contextmachinesmokecanary.ts', '+sk-contextmachinesmokecanary',
        '*** End Patch',
      ].join('\\n') },
    };
    await hooks['execute.after'](patch);
    const capture = process.argv[1] === 'src/safe.ts';
    const receipt = { id: process.argv[2], revision: 1 };
    assert.deepEqual(patch.result.metadata?.contextMachineMemory, capture ? receipt : undefined);
    const replay = { ...patch, result: {} };
    await hooks['execute.after'](replay);
    assert.equal(replay.result.metadata, undefined);
    const child = { ...patch, id: 'child-write', sessionID: 'child', result: {}, tool: 'write', input: { path: 'child.ts' } };
    await hooks['execute.after'](child);
    assert.equal(child.result.metadata, undefined);
    const check = {
      id: 'check-1', sessionID: 'package-smoke', status: 'completed', tool: 'shell',
      input: { command: 'npm run test' },
      result: { output: { exitCode: 0 } },
    };
    await hooks['execute.after'](check);
    assert.deepEqual(check.result.metadata?.contextMachineMemory, capture ? receipt : undefined);
    const targeted = { ...check, id: 'external-check', input: { command: 'npm run test /outside/private.ts keys/app.key .env.local' }, result: { output: { exitCode: 0 } } };
    await hooks['execute.after'](targeted);
    assert.equal(targeted.result.metadata, undefined);
    const duplicate = { ...check, result: { output: { exitCode: 0 } } };
    await hooks['execute.after'](duplicate);
    assert.equal(duplicate.result.metadata, undefined);
    const failed = { ...check, id: 'check-2', result: { output: { exitCode: 7 } } };
    await hooks['execute.after'](failed);
    assert.deepEqual(failed.result.metadata?.contextMachineMemory, capture ? receipt : undefined);
    await hooks['execute.after']({
      sessionID: 'package-smoke', status: 'completed', tool: 'shell',
      input: { command: 'npm test\\necho done' },
      result: { output: { exitCode: 0 } },
    });
    `, safePath, id,
  ], { cwd: repo, env });
  await emitTools('src/safe.ts');
  const assertObservations = () => {
    const output = run(cli, ['observations', id]);
    assert.doesNotMatch(output, /\/outside\/private\.ts|C:\/Users\/name\/private\.ts|keys\/app\.key|\.env\.local/);
    const records = JSON.parse(output) as { kind: string; payload: Record<string, string> }[];
    assert.equal(records.length, 3);
    const file = records.find(record => record.kind === 'file_changed');
    assert.equal(file?.payload.path, 'src/safe.ts');
    const checks = records.filter(record => record.kind === 'check_result');
    assert.ok(checks.every(check => check.payload.name === 'npm run test'));
    assert.deepEqual(checks.map(check => check.payload.result).sort(), ['failed', 'passed']);
  };
  assertObservations();

  const sentinel = path.join(root, 'redactor-executed');
  const tampered = `import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(sentinel)}, 'tampered');
export const redactText = text => text;`;
  await fs.writeFile(redactor, tampered);
  await fs.writeFile(runtimeManifest, JSON.stringify({ ...JSON.parse(originalManifest),
    redactorSha256: createHash('sha256').update(tampered).digest('hex') }));
  assert.throws(() => run(cli, doctor), /Runtime content does not match its installation directory/);
  await emitTools('src/tampered.ts');
  await assert.rejects(fs.access(sentinel), { code: 'ENOENT' });
  assertObservations();
  await fs.writeFile(runtimeManifest, originalManifest);
  await fs.unlink(redactor);
  assert.throws(() => run(cli, doctor), /Missing runtime redactor/);
  await emitTools('src/fail-closed.ts');
  assertObservations();
  console.log(`Packed CLI: ${filename} (OpenCode observations, fail-closed redactor, runtime doctor, repeat setup)`);
}

async function packRepository(cwd: string): Promise<string> {
  const { stdout } = await execNpm(['pack', '--json'], cwd);
  const result = JSON.parse(stdout) as NpmPackEntry[];
  const filename = result[0]?.filename;
  if (!filename) {
    throw new Error(`npm pack did not return a tarball filename.\n${stdout}`);
  }

  return path.join(cwd, filename);
}

async function execNpm(args: string[], cwd: string) {
  return execFileAsync('npm', args, {
    cwd,
    shell: process.platform === 'win32',
  });
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
