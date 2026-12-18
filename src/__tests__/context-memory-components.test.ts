import { expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { parse } from 'jsonc-parser';
import { doctorAgentComponents, installAgentComponents, uninstallAgentComponents, type ComponentClient } from '../context-memory/components.js';

const skills = ['contextengine', 'team-project-memory', 'team-memory-search', 'team-memory-capture', 'team-memory-maintenance'];

it('upgrades only unchanged owned legacy MCP entries', () => {
  const digest = (value: string) => createHash('sha256').update(value).digest('hex');
  for (const client of ['codex', 'claude', 'opencode'] as const) {
    const f = fixture();
    try {
      installAgentComponents(f.options(client));
      const relative = client === 'codex' ? '.codex/config.toml' : client === 'claude' ? '.mcp.json' : 'opencode.jsonc';
      const file = path.join(f.root, relative);
      const stateFile = path.join(f.root, '.context-machine-components-install.json');
      const current = fs.readFileSync(file, 'utf8');
      const legacy = current.replace('@mhrj/contextengine-mcp@0.1.5', '@mhrj/contextengine-mcp');
      const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      const entry = client === 'codex' ? legacy.trim() : JSON.stringify(client === 'opencode' ? parse(legacy).mcp.servers.contextengine : parse(legacy).mcpServers.contextengine);
      state.mcp[relative].entryHash = digest(entry);
      state.mcp[relative].contentHash = digest(legacy);
      fs.writeFileSync(file, legacy);
      fs.writeFileSync(stateFile, JSON.stringify(state));
      installAgentComponents(f.options(client));
      expect(fs.readFileSync(file, 'utf8')).toContain('@mhrj/contextengine-mcp@0.1.5');
      expect(doctorAgentComponents(f.options(client)).ok).toBe(true);
      fs.writeFileSync(file, legacy.replace('"-y"', '"--yes"'));
      expect(() => installAgentComponents(f.options(client))).toThrow();
      expect(fs.readFileSync(file, 'utf8')).toBe(legacy.replace('"-y"', '"--yes"'));
    } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
  }
});

it('moves only the owned OpenCode entry into the current server configuration', () => {
  const f = fixture();
  try {
    const file = path.join(f.root, 'opencode.jsonc');
    const stateFile = path.join(f.root, '.context-machine-components-install.json');
    installAgentComponents(f.options('opencode'));
    const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    const config = parse(fs.readFileSync(file, 'utf8'));
    const old = { type: 'local', command: ['npx', '-y', '@mhrj/contextengine-mcp@0.1.5'] };
    config.mcp = { servers: { other: { type: 'local', command: ['other'] } }, contextengine: old };
    state.mcp['opencode.jsonc'].entryHash = createHash('sha256').update(JSON.stringify(old)).digest('hex');
    fs.writeFileSync(file, JSON.stringify(config));
    fs.writeFileSync(stateFile, JSON.stringify(state));
    installAgentComponents(f.options('opencode'));
    const updated = parse(fs.readFileSync(file, 'utf8'));
    expect(updated.mcp.contextengine).toBeUndefined();
    expect(updated.mcp.servers.contextengine).toMatchObject({ ...old, protocol: 'legacy', codemode: false });
    expect(updated.mcp.servers.other.command).toEqual(['other']);
    expect(doctorAgentComponents(f.options('opencode')).ok).toBe(true);
    uninstallAgentComponents(f.options('opencode'));
    expect(parse(fs.readFileSync(file, 'utf8')).mcp.servers.contextengine).toBeUndefined();
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'context-machine-components-'));
  const skillsRoot = path.join(root, 'bundled-skills');
  for (const skill of skills) {
    const dir = path.join(skillsRoot, skill);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${skill}\n---\n${skill}\n`);
  }
  return { root, skillsRoot, options: (client: ComponentClient) => ({ cwd: root, skillsRoot, client }) };
}

it('installs all skills and MCP config for each host idempotently, then removes only owned files', () => {
  for (const client of ['codex', 'claude', 'opencode', 'copilot'] as const) {
    const f = fixture();
    try {
      expect(installAgentComponents(f.options(client)).length).toBeGreaterThan(5);
      expect(installAgentComponents(f.options(client))).toEqual([]);
      expect(doctorAgentComponents(f.options(client)).ok).toBe(true);
      const removed = uninstallAgentComponents(f.options(client));
      expect(removed.length).toBeGreaterThan(5);
      expect(doctorAgentComponents(f.options(client)).ok).toBe(false);
      if (client === 'codex') expect(fs.existsSync(path.join(f.root, '.codex/config.toml'))).toBe(false);
      expect(fs.existsSync(path.join(f.root, '.context-machine-components-install.json'))).toBe(false);
    } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
  }
});

it('shares the Claude and Copilot MCP entry and keeps it until last client uninstall', () => {
  const f = fixture();
  try {
    installAgentComponents(f.options('claude'));
    installAgentComponents(f.options('copilot'));
    const configFile = path.join(f.root, '.mcp.json');
    const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
    expect(config.mcpServers.contextengine).toEqual({ type: 'stdio', command: 'npx', args: ['-y', '@mhrj/contextengine-mcp@0.1.5'], tools: ['*'] });
    uninstallAgentComponents(f.options('claude'));
    expect(JSON.parse(fs.readFileSync(configFile, 'utf8')).mcpServers.contextengine).toBeDefined();
    uninstallAgentComponents(f.options('copilot'));
    expect(fs.existsSync(configFile)).toBe(false);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

it('adds Copilot tool access only to an unchanged owned entry', () => {
  const f = fixture();
  try {
    const options = f.options('copilot');
    installAgentComponents(options);
    const file = path.join(f.root, '.mcp.json');
    const stateFile = path.join(f.root, '.context-machine-components-install.json');
    const config = JSON.parse(fs.readFileSync(file, 'utf8'));
    const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    delete config.mcpServers.contextengine.tools;
    const digest = createHash('sha256').update(JSON.stringify(config.mcpServers.contextengine)).digest('hex');
    state.mcp['.mcp.json'].entryHash = digest;
    fs.writeFileSync(file, JSON.stringify(config));
    fs.writeFileSync(stateFile, JSON.stringify(state));
    installAgentComponents(options);
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).mcpServers.contextengine.tools).toEqual(['*']);
    expect(installAgentComponents(options)).toEqual([]);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

it('reports a user configured Copilot server that omits the required tools', () => {
  const f = fixture();
  try {
    const file = path.join(f.root, '.mcp.json');
    const original = JSON.stringify({ mcpServers: { contextengine: {
      type: 'stdio', command: 'npx', args: ['-y', '@mhrj/contextengine-mcp@0.1.5'], tools: ['other'],
    } } });
    fs.writeFileSync(file, original);
    expect(() => installAgentComponents(f.options('copilot'))).toThrow('does not enable the required tools');
    expect(doctorAgentComponents(f.options('copilot')).ok).toBe(false);
    expect(fs.readFileSync(file, 'utf8')).toBe(original);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

it('preserves OpenCode JSONC comments and unrelated settings through install and uninstall', () => {
  const f = fixture();
  try {
    const file = path.join(f.root, 'opencode.jsonc');
    fs.writeFileSync(file, '{\n  // keep comment\n  "model": "local/model",\n  "mcp": { "other": { "type": "local", "command": ["other"] } },\n}\n');
    installAgentComponents(f.options('opencode'));
    const installed = fs.readFileSync(file, 'utf8');
    expect(installed).toContain('// keep comment');
    expect(parse(installed).mcp.contextengine.command).toEqual(['npx', '-y', '@mhrj/contextengine-mcp@0.1.5']);
    uninstallAgentComponents(f.options('opencode'));
    const removed = fs.readFileSync(file, 'utf8');
    expect(removed).toContain('// keep comment');
    expect(parse(removed).model).toBe('local/model');
    expect(parse(removed).mcp.contextengine).toBeUndefined();
    expect(parse(removed).mcp.other.command).toEqual(['other']);
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

it('preserves user changes to a generated config after repeated setup', () => {
  const f = fixture();
  try {
    installAgentComponents(f.options('opencode'));
    const file = path.join(f.root, 'opencode.jsonc');
    const config = parse(fs.readFileSync(file, 'utf8'));
    config.model = 'local/model';
    fs.writeFileSync(file, JSON.stringify(config));
    installAgentComponents(f.options('opencode'));
    expect(doctorAgentComponents(f.options('opencode')).ok).toBe(true);
    uninstallAgentComponents(f.options('opencode'));
    expect(parse(fs.readFileSync(file, 'utf8')).model).toBe('local/model');
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

it('refuses conflicting MCP config and preserves edited skill files', () => {
  const f = fixture();
  try {
    const config = path.join(f.root, '.mcp.json');
    fs.writeFileSync(config, JSON.stringify({ mcpServers: { contextengine: { type: 'stdio', command: 'other', args: [] } } }));
    expect(() => installAgentComponents(f.options('claude'))).toThrow('A different contextengine MCP server');
    fs.unlinkSync(config);
    installAgentComponents(f.options('claude'));
    const skill = path.join(f.root, '.claude/skills/team-memory-search/SKILL.md');
    fs.writeFileSync(skill, 'user edit\n');
    expect(() => installAgentComponents(f.options('claude'))).toThrow('Existing skill was edited');
    uninstallAgentComponents(f.options('claude'));
    expect(fs.readFileSync(skill, 'utf8')).toBe('user edit\n');
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});

it('rejects tampered ownership paths before uninstall', () => {
  const f = fixture();
  try {
    fs.writeFileSync(path.join(f.root, '.context-machine-components-install.json'), JSON.stringify({
      clients: ['claude'], skills: { claude: { '../../outside': 'a'.repeat(64) } }, mcp: {},
    }));
    expect(() => uninstallAgentComponents(f.options('claude'))).toThrow('Invalid Context Machine skill state');
  } finally { fs.rmSync(f.root, { recursive: true, force: true }); }
});
