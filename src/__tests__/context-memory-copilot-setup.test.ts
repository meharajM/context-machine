import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { setupCopilotContextMemory, doctorCopilotContextMemory, uninstallCopilotContextMemory, type CopilotSetupOptions } from '../context-memory/copilot-setup.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
function fixture(): CopilotSetupOptions {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'context-memory-copilot-'));
  roots.push(cwd);
  const cli = path.join(cwd, 'cli.js');
  const skill = path.join(cwd, 'source.md');
  fs.writeFileSync(cli, '');
  fs.writeFileSync(skill, '---\nname: context-machine-memory\ndescription: test\n---\n');
  return { cwd, node: process.execPath, cli, skill, client: 'copilot' };
}

test('installs native hooks, skill and delegated agent idempotently and reversibly', () => {
  const o = fixture();
  const before = fs.readdirSync(o.cwd).sort();
  expect(setupCopilotContextMemory({ ...o, dryRun: true }).length).toBe(4);
  expect(fs.readdirSync(o.cwd).sort()).toEqual(before);
  setupCopilotContextMemory(o);
  expect(fs.readFileSync(path.join(o.cwd, '.github/skills/context-machine-memory/SKILL.md'), 'utf8')).toContain(o.cli);
  const hooks = JSON.parse(fs.readFileSync(path.join(o.cwd, '.github/hooks/context-machine-memory.json'), 'utf8'));
  expect(hooks.version).toBe(1);
  expect(hooks.hooks.sessionStart[0].command).toContain('copilot');
  expect(hooks.hooks.postToolUse[0].timeoutSec).toBe(3);
  expect(doctorCopilotContextMemory(o).ok).toBe(true);
  expect(setupCopilotContextMemory(o)).toEqual([]);
  uninstallCopilotContextMemory(o);
  expect(doctorCopilotContextMemory(o).ok).toBe(false);
  expect(uninstallCopilotContextMemory(o)).toEqual([]);
});

test('preserves user edits and rejects links or conflicting files', () => {
  const o = fixture();
  setupCopilotContextMemory(o);
  const agent = path.join(o.cwd, '.github/agents/context-machine-memory.agent.md');
  fs.writeFileSync(agent, 'user edit');
  expect(doctorCopilotContextMemory(o).ok).toBe(false);
  expect(() => setupCopilotContextMemory(o)).toThrow();
  uninstallCopilotContextMemory(o);
  expect(fs.readFileSync(agent, 'utf8')).toBe('user edit');
  const other = fixture();
  fs.symlinkSync(o.cwd, path.join(other.cwd, '.github'));
  expect(() => setupCopilotContextMemory(other)).toThrow();
});

test('upgrades owned files when the runtime moves', () => {
  const o = fixture();
  setupCopilotContextMemory(o);
  const cli = path.join(o.cwd, 'new-cli.js');
  fs.writeFileSync(cli, '');
  const upgraded = { ...o, cli };
  setupCopilotContextMemory(upgraded);
  expect(doctorCopilotContextMemory(upgraded).ok).toBe(true);
  expect(fs.readFileSync(path.join(o.cwd, '.github/hooks/context-machine-memory.json'), 'utf8')).toContain(cli);
});
