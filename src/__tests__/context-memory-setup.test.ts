import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { setupContextMemory, uninstallContextMemory, type SetupOptions } from '../context-memory/setup.js';
import { doctorContextMemory } from '../context-memory/doctor.js';

describe('context-memory setup', () => {
  let dir: string;
  let options: SetupOptions;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'context-memory-setup-'));
    const skill = path.join(dir, 'skill.md');
    fs.writeFileSync(skill, '# ContextMemory\n');
    const cwd = path.join(dir, 'repo');
    fs.mkdirSync(cwd);
    options = { cwd, skill, node: process.execPath, cli: skill, client: 'codex' };
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const client of ['codex', 'claude'] as const) {
    it('installs and removes ' + client + ' without losing user settings', () => {
      options.client = client;
      const config = path.join(options.cwd, client === 'codex' ? '.codex/hooks.json' : '.claude/settings.json');
      fs.mkdirSync(path.dirname(config), { recursive: true });
      const original = { custom: true, hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo user' }] }] } };
      fs.writeFileSync(config, JSON.stringify(original));
      expect(setupContextMemory({ ...options, dryRun: true }).length).toBeGreaterThan(0);
      expect(JSON.parse(fs.readFileSync(config, 'utf8'))).toEqual(original);
      setupContextMemory(options);
      const skill = path.join(options.cwd, client === 'codex' ? '.agents/skills/context-machine-memory/SKILL.md' : '.claude/skills/context-machine-memory/SKILL.md');
      expect(fs.readFileSync(skill, 'utf8')).toContain(options.node);
      expect(fs.readFileSync(skill, 'utf8')).toContain(options.cli);
      const agent = path.join(options.cwd, client === 'codex' ? '.codex/agents/context-machine-memory.toml' : '.claude/agents/context-machine-memory.md');
      const definition = fs.readFileSync(agent, 'utf8');
      expect(definition).toContain('context-machine-memory');
      expect(definition).toContain(client === 'codex' ? 'developer_instructions' : 'background: true');
      expect(definition).toContain('--client and --session');
      expect(definition).toContain('Never substitute the subagent session ID');
      expect(definition).toContain('read_context');
      if (client === 'claude') expect(definition).toContain('mcp__contextengine__read_context');
      expect(doctorContextMemory(options).ok).toBe(true);
      expect(setupContextMemory(options)).toEqual([]);
      uninstallContextMemory(options);
      expect(fs.existsSync(agent)).toBe(false);
      expect(JSON.parse(fs.readFileSync(config, 'utf8'))).toEqual(original);
    });
  }
  it('preserves edited skills and rejects malformed settings', () => {
    const config = path.join(options.cwd, '.codex/hooks.json');
    fs.mkdirSync(path.dirname(config));
    fs.writeFileSync(config, '{bad');
    expect(() => setupContextMemory(options)).toThrow();
    fs.unlinkSync(config);
    setupContextMemory(options);
    const skill = path.join(options.cwd, '.agents/skills/context-machine-memory/SKILL.md');
    fs.writeFileSync(skill, 'user edits');
    const agent = path.join(options.cwd, '.codex/agents/context-machine-memory.toml');
    fs.writeFileSync(agent, 'user agent edits');
    uninstallContextMemory(options);
    expect(fs.readFileSync(skill, 'utf8')).toBe('user edits');
    expect(fs.readFileSync(agent, 'utf8')).toBe('user agent edits');
  });
  it('upgrades owned hooks and skills when the runtime moves', () => {
    setupContextMemory(options);
    const nextCli = path.join(dir, 'new-cli.js');
    fs.writeFileSync(nextCli, '');
    fs.writeFileSync(options.skill, '# Updated skill\n');
    const upgraded = { ...options, cli: nextCli };
    setupContextMemory(upgraded);
    expect(doctorContextMemory(upgraded).ok).toBe(true);
    const config = fs.readFileSync(path.join(options.cwd, '.codex/hooks.json'), 'utf8');
    expect(config).toContain(nextCli);
    expect(config).not.toContain(options.cli);
    const skill = path.join(options.cwd, '.agents/skills/context-machine-memory/SKILL.md');
    fs.writeFileSync(skill, 'user edit');
    expect(() => setupContextMemory(options)).toThrow();
    expect(fs.readFileSync(skill, 'utf8')).toBe('user edit');
  });
});
