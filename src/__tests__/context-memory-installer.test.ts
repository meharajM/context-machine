import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { detectAgents, installRuntime } from '../context-memory/installer.js';

it('uses a canonical runtime path when the home directory is a symlink', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'context-machine-installer-'));
  const previousHome = process.env.HOME;
  try {
    const home = path.join(root, 'home');
    const link = path.join(root, 'home-link');
    fs.mkdirSync(home);
    fs.symlinkSync(home, link);
    process.env.HOME = link;
    const pkg = path.join(root, 'package');
    const companion = 'build/context-memory/redact.js';
    const redactorSha256 = createHash('sha256').update(companion).digest('hex');
    const files = ['package.json', 'THIRD-PARTY-LICENSES.txt', 'build/context-memory/cli.js', companion, 'skills/context-machine-memory/SKILL.md',
      'integrations/opencode/context-memory.js', 'integrations/opencode/context-machine-memory.md'];
    for (const file of files) {
      const target = path.join(pkg, file);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, file === 'package.json' ? JSON.stringify({ name: '@mhrj/context-machine', contextMachineRuntime: true, redactorSha256 }) : file);
    }
    const installed = installRuntime(path.join(pkg, 'build/context-memory/cli.js'));
    expect(installed).toBe(fs.realpathSync(installed));
    expect(installRuntime(installed)).toBe(installed);
    const redactor = path.join(path.dirname(installed), 'redact.js');
    expect(fs.readFileSync(redactor, 'utf8')).toBe('build/context-memory/redact.js');
    fs.writeFileSync(redactor, 'changed');
    expect(() => installRuntime(path.join(pkg, 'build/context-memory/cli.js'), false))
      .toThrow('Invalid runtime redactor (redact.js)');
    const installedManifest = path.resolve(path.dirname(installed), '../../package.json');
    const manifest = fs.readFileSync(installedManifest, 'utf8');
    fs.writeFileSync(installedManifest, JSON.stringify({
      ...JSON.parse(manifest),
      redactorSha256: createHash('sha256').update('changed').digest('hex'),
    }));
    expect(() => installRuntime(installed, false)).toThrow('Runtime content does not match its installation directory');
    fs.writeFileSync(installedManifest, manifest);
    fs.unlinkSync(redactor);
    expect(() => installRuntime(installed, false)).toThrow('Missing runtime redactor (redact.js)');
  } finally {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it('detects Copilot bundled with a custom VS Code installation', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'context-machine-editor-'));
  const previousPath = process.env.PATH;
  const previousHome = process.env.HOME;
  try {
    const bin = path.join(root, 'app/bin');
    const extension = path.join(root, 'app/extensions/copilot');
    fs.mkdirSync(bin, { recursive: true });
    fs.mkdirSync(extension, { recursive: true });
    fs.writeFileSync(path.join(bin, 'code'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    fs.writeFileSync(path.join(extension, 'package.json'), JSON.stringify({ name: 'copilot-chat', publisher: 'GitHub' }));
    process.env.PATH = bin;
    process.env.HOME = root;
    expect(detectAgents().copilot).toContain('VS Code Copilot');
  } finally {
    if (previousPath === undefined) delete process.env.PATH; else process.env.PATH = previousPath;
    if (previousHome === undefined) delete process.env.HOME; else process.env.HOME = previousHome;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
