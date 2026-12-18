import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { applyEdits, modify, parse, type ParseError } from 'jsonc-parser';

export type ComponentClient = 'codex' | 'claude' | 'opencode' | 'copilot';
export interface ComponentOptions {
  cwd: string;
  client: ComponentClient;
  skillsRoot: string;
  dryRun?: boolean;
  global?: boolean;
  vscode?: boolean;
}

const skillNames = ['contextengine', 'team-project-memory', 'team-memory-search', 'team-memory-capture', 'team-memory-maintenance'];
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const clients: ComponentClient[] = ['codex', 'claude', 'opencode', 'copilot'];
const codexStart = '# >>> Context Machine managed MCP server';
const codexEnd = '# <<< Context Machine managed MCP server';
const mcpPackage = '@mhrj/contextengine-mcp@0.1.5';
const legacyMcpPackage = '@mhrj/contextengine-mcp';
const previousMcpPackage = '@mhrj/contextengine-mcp@0.1.4';
const mcpCommand = ['npx', '-y', mcpPackage];

type McpRecord = { clients: ComponentClient[]; owned: boolean; entryHash: string; contentHash: string; fileCreated: boolean };
type InstallState = {
  clients: ComponentClient[];
  skills: Partial<Record<ComponentClient, Record<string, string>>>;
  mcp: Record<string, McpRecord>;
};
type JsonObject = Record<string, unknown>;

function object(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function safePath(root: string, relative: string): string {
  if (!relative || path.posix.isAbsolute(relative) || path.win32.isAbsolute(relative) ||
      relative.includes('\\') || relative.split('/').some(part => part === '..' || part === '.'))
    throw new Error('Unsafe Context Machine component path');
  const resolved = path.resolve(root, relative);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) throw new Error('Unsafe Context Machine component path');
  let current = root;
  for (const part of relative.split('/')) {
    current = path.join(current, part);
    try {
      if (fs.lstatSync(current).isSymbolicLink()) throw new Error('Unsafe Context Machine component path');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return current;
}

function readFile(file: string): string | null {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1) throw new Error('Expected regular component file');
    return fs.readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

function writeFile(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temp, content, { flag: 'wx', mode: fs.existsSync(file) ? fs.statSync(file).mode & 0o777 : 0o600 });
    fs.renameSync(temp, file);
  } finally { try { fs.unlinkSync(temp); } catch { /* already moved */ } }
}

function readState(file: string): InstallState {
  const raw = readFile(file);
  if (raw === null) return { clients: [], skills: {}, mcp: {} };
  const state: unknown = JSON.parse(raw);
  if (!object(state) || !Array.isArray(state.clients) || !state.clients.every(client => clients.includes(client as ComponentClient)) ||
      !object(state.skills) || !object(state.mcp)) throw new Error('Invalid Context Machine component state');
  for (const [client, files] of Object.entries(state.skills)) {
    if (!clients.includes(client as ComponentClient) || !object(files) ||
        Object.entries(files).some(([relative, digest]) => typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest) ||
          ![false, true].some(global => skillNames.some(skill => relative.startsWith(`${skillBase(client as ComponentClient, global)}/${skill}/`))) ||
          !safeStatePath(relative)))
      throw new Error('Invalid Context Machine skill state');
  }
  for (const [relative, record] of Object.entries(state.mcp)) {
    if (!object(record) || !Array.isArray(record.clients) || !record.clients.every(client => clients.includes(client as ComponentClient)) ||
        typeof record.owned !== 'boolean' || typeof record.fileCreated !== 'boolean' ||
        typeof record.entryHash !== 'string' || (record.owned ? !/^[a-f0-9]{64}$/.test(record.entryHash) : record.entryHash !== '' && !/^[a-f0-9]{64}$/.test(record.entryHash)) ||
        typeof record.contentHash !== 'string' || !/^[a-f0-9]{64}$/.test(record.contentHash) ||
        !['.codex/config.toml', '.mcp.json', 'opencode.json', 'opencode.jsonc', '.claude.json', '.copilot/mcp-config.json',
          '.config/opencode/opencode.json', '.config/opencode/opencode.jsonc', vscodeConfig()].includes(relative) ||
        !safeStatePath(relative))
      throw new Error('Invalid Context Machine MCP state');
  }
  return state as InstallState;
}

function safeStatePath(relative: string): boolean {
  return !!relative && !path.posix.isAbsolute(relative) && !path.win32.isAbsolute(relative) &&
    !relative.includes('\\') && !relative.split('/').some(part => part === '..' || part === '.');
}

function skillBase(client: ComponentClient, global = false): string {
  if (global && client === 'opencode') return '.config/opencode/skills';
  if (global && client === 'copilot') return '.copilot/skills';
  return ({ codex: '.agents/skills', claude: '.claude/skills', opencode: '.opencode/skills', copilot: '.github/skills' })[client];
}

function vscodeConfig(): string {
  return process.platform === 'darwin' ? 'Library/Application Support/Code/User/mcp.json' : '.config/Code/User/mcp.json';
}

function collectSkills(skillsRoot: string): Map<string, string> {
  const result = new Map<string, string>();
  for (const skill of skillNames) {
    const directory = path.join(skillsRoot, skill);
    if (!fs.statSync(directory).isDirectory()) throw new Error('Missing bundled skill: ' + skill);
    const walk = (dir: string, prefix: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const source = path.join(dir, entry.name);
        const relative = path.posix.join(skill, prefix, entry.name);
        if (entry.isSymbolicLink()) throw new Error('Bundled skills must not contain symlinks');
        if (entry.isDirectory()) walk(source, path.posix.join(prefix, entry.name));
        else if (entry.isFile()) result.set(relative, fs.readFileSync(source, 'utf8'));
      }
    };
    walk(directory, '');
  }
  return result;
}

function mcpPath(root: string, client: ComponentClient, global = false, vscode = false): string {
  if (global && vscode) return path.join(root, vscodeConfig());
  if (global && client === 'claude') return path.join(root, '.claude.json');
  if (global && client === 'copilot') return path.join(root, '.copilot/mcp-config.json');
  if (global && client === 'opencode') root = path.join(root, '.config/opencode');
  if (client === 'codex') return path.join(root, '.codex/config.toml');
  if (client === 'claude' || client === 'copilot') return path.join(root, '.mcp.json');
  const json = path.join(root, 'opencode.json');
  const jsonc = path.join(root, 'opencode.jsonc');
  if (fs.existsSync(json) && fs.existsSync(jsonc)) throw new Error('Both opencode.json and opencode.jsonc exist; choose one before setup');
  return fs.existsSync(json) ? json : jsonc;
}

function parseJsonConfig(source: string, strictJson: boolean): JsonObject {
  if (strictJson) JSON.parse(source);
  const errors: ParseError[] = [];
  const value: unknown = parse(source, errors, { allowTrailingComma: !strictJson });
  if (errors.length || !object(value)) throw new Error('Invalid MCP configuration; existing file preserved');
  return value;
}

function entryPath(client: ComponentClient, vscode = false, config: JsonObject = {}): string[] {
  if (vscode) return ['servers', 'contextengine'];
  if (client === 'opencode') {
    const mcp = object(config.mcp) ? config.mcp : {};
    // OpenCode's current format nests servers; preserve existing legacy configurations.
    const legacy = !('servers' in mcp) && Object.keys(mcp).some(key => key !== 'contextengine');
    return legacy ? ['mcp', 'contextengine'] : ['mcp', 'servers', 'contextengine'];
  }
  return ['mcpServers', 'contextengine'];
}

function entryFor(client: ComponentClient, packageName = mcpPackage): JsonObject {
  return client === 'opencode'
    ? { type: 'local', command: packageName === mcpPackage ? mcpCommand : ['npx', '-y', packageName] }
    : { type: 'stdio', command: 'npx', args: ['-y', packageName], ...(client === 'copilot' ? { tools: ['*'] } : {}) };
}

function at(value: unknown, keys: string[]): unknown {
  let current = value;
  for (const key of keys) current = object(current) ? current[key] : undefined;
  return current;
}

function equivalent(client: ComponentClient, value: unknown): boolean {
  if (!object(value)) return false;
  const expected = entryFor(client);
  return expected.type === value.type && (client === 'opencode'
    ? JSON.stringify(value.command) === JSON.stringify(expected.command)
    : value.command === expected.command && JSON.stringify(value.args) === JSON.stringify(expected.args));
}

function copilotToolsAvailable(value: unknown): boolean {
  if (!object(value) || !Array.isArray(value.tools)) return false;
  const tools = value.tools;
  return tools.includes('*') || ['read_context', 'search_context_topics'].every(tool => tools.includes(tool));
}

function updateJson(source: string, client: ComponentClient, value: JsonObject | undefined, vscode = false): string {
  const updated = applyEdits(source, modify(source, entryPath(client, vscode, parseJsonConfig(source, false)), value, {
    formattingOptions: { insertSpaces: true, tabSize: 2, eol: '\n' },
  }));
  if (client !== 'opencode' && !vscode) JSON.parse(updated);
  return updated;
}

function codexBlock(source: string): string | null {
  const start = source.indexOf(codexStart);
  const end = source.indexOf(codexEnd);
  if (start === -1 && end === -1) return null;
  if (start === -1 || end < start) throw new Error('Malformed Context Machine section in Codex config; preserve and review it first');
  return source.slice(start, end + codexEnd.length);
}

function expectedCodexBlock(packageName = mcpPackage): string {
  return `${codexStart}\n[mcp_servers.contextengine]\ncommand = "npx"\nargs = ["-y", "${packageName}"]\n${codexEnd}`;
}

function sameCodexServer(source: string): boolean {
  const section = /^\[mcp_servers\.contextengine\]\s*([\s\S]*?)(?=^\[|\s*$)/m.exec(source)?.[1];
  return !!section && /^command\s*=\s*["']npx["']\s*$/m.test(section) &&
    /^args\s*=\s*\[\s*["']-y["']\s*,\s*["']([^"']+)["']\s*\]\s*$/m.exec(section)?.[1] === mcpPackage;
}

function addCodex(source: string, record?: McpRecord): { text: string; owned: boolean } {
  const block = codexBlock(source);
  if (block !== null) {
    if ([legacyMcpPackage, previousMcpPackage].some(pkg => block === expectedCodexBlock(pkg)) && record?.owned && hash(block) === record.entryHash)
      return { text: source.replace(block, expectedCodexBlock()), owned: true };
    if (block !== expectedCodexBlock()) throw new Error('Context Machine MCP config changed; preserve and review it first');
    return { text: source, owned: true };
  }
  if (sameCodexServer(source)) return { text: source, owned: false };
  if (/^\[mcp_servers\.contextengine(?:\.|\])|^mcp_servers\s*=/m.test(source))
    throw new Error('A different contextengine MCP server is already configured in Codex');
  const text = (source && !source.endsWith('\n') ? source + '\n' : source) + (source ? '\n' : '') + expectedCodexBlock() + '\n';
  return { text, owned: true };
}

function removeCodex(source: string): string {
  const block = codexBlock(source);
  if (block !== expectedCodexBlock()) return source;
  const start = source.indexOf(block);
  const end = start + block.length;
  return source.slice(0, start).replace(/\n{3,}$/, '\n\n') + source.slice(end).replace(/^\n/, '');
}

function existingGlobalSkills(root: string, client: ComponentClient, state: InstallState): Set<string> {
  const base = skillBase(client, true);
  safePath(root, base);
  return new Set(skillNames.filter(name => {
    const relative = `${base}/${name}/SKILL.md`;
    const directory = path.join(root, base, name);
    if (fs.lstatSync(directory, { throwIfNoEntry: false })?.isSymbolicLink()) {
      if (state.skills[client]?.[relative] || !fs.existsSync(path.join(directory, 'SKILL.md')))
        throw new Error('Unsafe or broken existing skill: ' + name);
      return true;
    }
    return !state.skills[client]?.[relative] && readFile(safePath(root, relative)) !== null;
  }));
}

function skillChanges(root: string, client: ComponentClient, sourceRoot: string, state: InstallState, dryRun: boolean, global = false): string[] {
  const desired = collectSkills(sourceRoot);
  const owned = { ...(state.skills[client] ?? {}) };
  const preserved = global ? existingGlobalSkills(root, client, state) : new Set<string>();
  if (!dryRun && preserved.size) console.warn('Preserving existing user skills: ' + [...preserved].join(', '));
  const changed: string[] = [];
  for (const [source, content] of desired) {
    if (preserved.has(source.split('/')[0])) continue;
    const relative = path.posix.join(skillBase(client, global), source);
    const target = safePath(root, relative);
    const existing = readFile(target);
    const currentHash = existing === null ? null : hash(existing);
    const nextHash = hash(content);
    const previousHash = owned[relative];
    if (previousHash && currentHash !== previousHash && currentHash !== nextHash)
      throw new Error('Existing skill was edited; preserve and review it first: ' + relative);
    if (!previousHash && existing !== null && existing !== content)
      throw new Error('Existing skill differs; preserve and review it first: ' + relative);
    if (existing !== content) {
      changed.push(relative);
      if (!dryRun) writeFile(target, content);
      owned[relative] = nextHash;
    } else if (previousHash) owned[relative] = nextHash;
  }
  if (Object.keys(owned).length) state.skills[client] = owned;
  else delete state.skills[client];
  return changed;
}

function componentStatePath(root: string): string {
  return path.join(root, '.context-machine-components-install.json');
}

export function installAgentComponents(options: ComponentOptions): string[] {
  const root = fs.realpathSync(options.cwd);
  const stateFile = componentStatePath(root);
  if (fs.lstatSync(stateFile, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('Unsafe Context Machine component state');
  const state = readState(stateFile);
  const before = JSON.stringify(state);
  const preview = JSON.parse(JSON.stringify(state)) as InstallState;
  const skills = skillChanges(root, options.client, options.skillsRoot, preview, true, options.global);
  const file = mcpPath(root, options.client, options.global, options.vscode);
  const relative = path.relative(root, file).split(path.sep).join('/');
  safePath(root, relative);
  const source = readFile(file) ?? (options.client === 'codex' ? '' : '{}\n');
  const config = options.client === 'codex' ? {} : parseJsonConfig(source, options.client !== 'opencode' && !options.vscode);
  const pathKeys = entryPath(options.client, options.vscode, config);
  const desiredEntry = options.vscode ? { type: 'stdio', command: 'npx', args: ['-y', mcpPackage] } : options.client === 'opencode' && pathKeys.length === 3
    ? { ...entryFor(options.client), protocol: 'legacy', codemode: false } : entryFor(options.client);
  let content = source;
  let owned = state.mcp[relative]?.owned ?? false;
  let fileCreated = state.mcp[relative]?.fileCreated ?? !fs.existsSync(file);
  if (state.mcp[relative] && hash(source) !== state.mcp[relative].contentHash) fileCreated = false;
  if (options.client === 'codex') {
    const result = addCodex(source, state.mcp[relative]);
    content = result.text;
    owned = state.mcp[relative]?.owned ?? result.owned;
  } else {
    const record = state.mcp[relative];
    if (options.client === 'opencode' && pathKeys.length === 3 && at(config, ['mcp', 'contextengine']) !== undefined) {
      const old = at(config, ['mcp', 'contextengine']);
      if (at(config, pathKeys) !== undefined || !record?.owned || hash(JSON.stringify(old)) !== record.entryHash || !equivalent('opencode', old))
        throw new Error('Conflicting OpenCode MCP configuration; preserve and review it first');
      content = applyEdits(source, modify(source, ['mcp', 'contextengine'], undefined, {}));
      content = updateJson(content, options.client, desiredEntry);
      owned = true;
    } else {
      const current = at(config, pathKeys);
      const unchangedOwned = current !== undefined && record?.owned && hash(JSON.stringify(current)) === record.entryHash;
      const oldPackage = [legacyMcpPackage, previousMcpPackage].some(pkg => {
        const expected = entryFor(options.client, pkg);
        if (!object(current) || current.type !== expected.type) return false;
        return JSON.stringify(current.command) === JSON.stringify(expected.command) &&
          JSON.stringify(current.args) === JSON.stringify(expected.args);
      });
      const needsCopilotTools = options.client === 'copilot' && !options.vscode && object(current) && current.tools === undefined;
      const needsOpenCodeUpdate = options.client === 'opencode' && pathKeys.length === 3 && equivalent('opencode', current) &&
        JSON.stringify(current) !== JSON.stringify(desiredEntry);
      if (unchangedOwned && (oldPackage || needsCopilotTools || needsOpenCodeUpdate)) {
        content = updateJson(source, options.client, desiredEntry, options.vscode);
        owned = true;
      } else if (current !== undefined) {
        if (!equivalent(options.client, current)) throw new Error('A different contextengine MCP server is already configured in ' + relative);
        if (options.client === 'copilot' && !options.vscode && !copilotToolsAvailable(current))
          throw new Error('Existing Copilot contextengine entry does not enable the required tools; review it first');
        if (record?.owned && !unchangedOwned) throw new Error('Context Machine MCP config changed; preserve and review it first');
        owned = record?.owned ?? false;
      } else {
        if (record?.owned && record.clients.length) throw new Error('Context Machine MCP config was removed; review before reinstalling');
        content = updateJson(source, options.client, desiredEntry, options.vscode);
        owned = true;
      }
    }
  }
  if (content !== source) {
    if (!options.dryRun) writeFile(file, content);
  }
  if (!options.dryRun) skillChanges(root, options.client, options.skillsRoot, state, false, options.global);
  const record = state.mcp[relative] ?? { clients: [], owned, entryHash: '', contentHash: '', fileCreated };
  record.clients = [...new Set([...record.clients, options.client])];
  record.owned ||= owned;
  record.fileCreated = fileCreated;
  if (record.owned) record.entryHash = hash(options.client === 'codex'
    ? expectedCodexBlock() : JSON.stringify(at(parseJsonConfig(content, false), pathKeys)));
  record.contentHash = hash(content);
  state.mcp[relative] = record;
  state.clients = [...new Set([...state.clients, options.client])];
  const stateChanged = before !== JSON.stringify(state);
  if (!options.dryRun && stateChanged) writeFile(stateFile, JSON.stringify(state, null, 2) + '\n');
  return [...skills, ...(content !== source ? [relative] : []), ...(stateChanged ? [path.basename(stateFile)] : [])];
}

export function uninstallAgentComponents(options: ComponentOptions): string[] {
  const root = fs.realpathSync(options.cwd);
  const stateFile = componentStatePath(root);
  const state = readState(stateFile);
  const changed: string[] = [];
  for (const [relative, digest] of Object.entries(state.skills[options.client] ?? {})) {
    const file = safePath(root, relative);
    const current = readFile(file);
    if (current !== null && hash(current) === digest) {
      changed.push(relative);
      if (!options.dryRun) fs.unlinkSync(file);
    }
  }
  delete state.skills[options.client];
  for (const [relative, record] of Object.entries(state.mcp)) {
    if (!record.clients.includes(options.client)) continue;
    record.clients = record.clients.filter(client => client !== options.client);
    if (record.clients.length) continue;
    if (record.owned) {
      const file = safePath(root, relative);
      const source = readFile(file);
      if (source !== null) {
        if (relative.endsWith('config.toml')) {
          if (hash(expectedCodexBlock()) === record.entryHash && codexBlock(source) === expectedCodexBlock()) {
            changed.push(relative);
            const next = removeCodex(source);
            if (!options.dryRun) {
              if (record.fileCreated && hash(source) === record.contentHash) fs.unlinkSync(file);
              else writeFile(file, next);
            }
          }
        } else {
          const client = options.client;
          const config = parseJsonConfig(source, relative === '.mcp.json' || relative === '.claude.json' || relative === '.copilot/mcp-config.json');
          const vscode = relative === vscodeConfig();
          const current = at(config, entryPath(client, vscode, config));
          if (current !== undefined && hash(JSON.stringify(current)) === record.entryHash) {
            changed.push(relative);
            const next = updateJson(source, client, undefined, vscode);
            if (!options.dryRun) {
              if (record.fileCreated && hash(source) === record.contentHash) fs.unlinkSync(file);
              else writeFile(file, next);
            }
          }
        }
      }
    }
    delete state.mcp[relative];
  }
  state.clients = state.clients.filter(client => client !== options.client);
  for (const [relative, record] of Object.entries(state.mcp)) {
    if (!record.clients.length) delete state.mcp[relative];
  }
  const empty = state.clients.length === 0 && Object.keys(state.skills).length === 0 && Object.keys(state.mcp).length === 0;
  if (empty) {
    if (readFile(stateFile) !== null) changed.push(path.basename(stateFile));
    if (!options.dryRun) { try { fs.unlinkSync(stateFile); } catch { /* already absent */ } }
  } else if (!options.dryRun) writeFile(stateFile, JSON.stringify(state, null, 2) + '\n');
  return changed;
}

export function doctorAgentComponents(options: ComponentOptions): { ok: boolean; issues: string[] } {
  const root = fs.realpathSync(options.cwd);
  const issues: string[] = [];
  try {
    const preserved = options.global ? existingGlobalSkills(root, options.client, readState(componentStatePath(root))) : new Set<string>();
    for (const [source, content] of collectSkills(options.skillsRoot)) {
      if (preserved.has(source.split('/')[0])) continue;
      const relative = path.posix.join(skillBase(options.client, options.global), source);
      if (readFile(safePath(root, relative)) !== content) issues.push('Missing or changed: ' + relative);
    }
    const file = mcpPath(root, options.client, options.global, options.vscode);
    const source = readFile(file);
    if (source === null) issues.push('Missing MCP configuration: ' + path.relative(root, file));
    else if (options.client === 'codex') {
      if (codexBlock(source) !== expectedCodexBlock() && !sameCodexServer(source)) issues.push('Missing or changed Codex MCP server');
    } else if (!equivalent(options.client, at(parseJsonConfig(source, options.client !== 'opencode' && !options.vscode), entryPath(options.client, options.vscode, parseJsonConfig(source, false))))) {
      issues.push('Missing or changed ContextEngine MCP server');
    } else if (options.client === 'copilot' && !options.vscode && !copilotToolsAvailable(at(parseJsonConfig(source, true), ['mcpServers', 'contextengine']))) {
      issues.push('Copilot ContextEngine tools are not enabled');
    }
    return { ok: issues.length === 0, issues };
  } catch (error) {
    return { ok: false, issues: [...issues, error instanceof Error ? error.message : 'Invalid component installation'] };
  }
}
