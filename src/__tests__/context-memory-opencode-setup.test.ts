import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { setupOpenCodeContextMemory, doctorOpenCodeContextMemory, uninstallOpenCodeContextMemory } from '../context-memory/opencode-setup.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
function fixture() {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'context-memory-opencode-'));
  roots.push(cwd);
  const cli = path.join(cwd, 'cli.js');
  fs.writeFileSync(cli, '');
  return { cwd, node: process.execPath, cli, skill: path.resolve('skills/context-machine-memory/SKILL.md'), client: 'opencode' as const };
}

test('installs native plugin, skill and subagent idempotently', () => {
  const o = fixture();
  expect(setupOpenCodeContextMemory({ ...o, dryRun: true })).toHaveLength(4);
  expect(fs.readdirSync(o.cwd)).toEqual(['cli.js']);
  setupOpenCodeContextMemory(o);
  expect(fs.readFileSync(path.join(o.cwd, '.opencode/skills/context-machine-memory/SKILL.md'), 'utf8')).toContain(o.cli);
  const plugin = fs.readFileSync(path.join(o.cwd, '.opencode/plugins/context-machine-memory.js'), 'utf8');
  expect(plugin).toContain(JSON.stringify(o.cli));
  expect(plugin).toContain("ctx.tool.hook('execute.after'");
  expect(fs.readFileSync(path.join(o.cwd, '.opencode/agents/context-machine-memory.md'), 'utf8')).toContain(o.cli);
  expect(doctorOpenCodeContextMemory(o).ok).toBe(true);
  expect(setupOpenCodeContextMemory(o)).toEqual([]);
  uninstallOpenCodeContextMemory(o);
  expect(doctorOpenCodeContextMemory(o).ok).toBe(false);
  expect(uninstallOpenCodeContextMemory(o)).toEqual([]);
});

test('preserves user edits and refuses symlinks', () => {
  const o = fixture();
  setupOpenCodeContextMemory(o);
  const agent = path.join(o.cwd, '.opencode/agents/context-machine-memory.md');
  fs.writeFileSync(agent, 'user edit');
  expect(doctorOpenCodeContextMemory(o).ok).toBe(false);
  expect(() => setupOpenCodeContextMemory(o)).toThrow();
  uninstallOpenCodeContextMemory(o);
  expect(fs.readFileSync(agent, 'utf8')).toBe('user edit');
  const state = JSON.parse(fs.readFileSync(path.join(o.cwd, '.context-machine-memory-opencode-install.json'), 'utf8'));
  expect(Object.keys(state)).toEqual(['.opencode/agents/context-machine-memory.md']);
  expect(uninstallOpenCodeContextMemory(o)).toEqual([]);
  const other = fixture();
  fs.symlinkSync(o.cwd, path.join(other.cwd, '.opencode'));
  expect(() => setupOpenCodeContextMemory(other)).toThrow();
});

test('upgrades owned files when the runtime moves', () => {
  const o = fixture();
  setupOpenCodeContextMemory(o);
  const cli = path.join(o.cwd, 'new-cli.js');
  fs.writeFileSync(cli, '');
  const upgraded = { ...o, cli };
  setupOpenCodeContextMemory(upgraded);
  expect(doctorOpenCodeContextMemory(upgraded).ok).toBe(true);
  expect(fs.readFileSync(path.join(o.cwd, '.opencode/plugins/context-machine-memory.js'), 'utf8')).toContain(cli);
});
