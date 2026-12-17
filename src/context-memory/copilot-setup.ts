import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { copilotAgent } from './adapters/copilot.js';
import { installedSkill } from './setup.js';

export type CopilotSetupOptions = {
  cwd: string; node: string; cli: string; skill: string; client: 'copilot'; dryRun?: boolean; global?: boolean;
};

type Entry = { file: string; content: string };
type State = { owned: Record<string, string> };
const stateFile = '.context-machine-memory-copilot-install.json';
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const quote = (s: string) => "'" + s.replace(/'/g, "'\\''") + "'";

function entries(o: CopilotSetupOptions): Entry[] {
  for (const p of [o.node, o.cli, o.skill]) {
    if (!path.isAbsolute(p) || !fs.statSync(p).isFile()) throw new Error('Expected existing absolute file paths');
  }
  const hooks = Object.fromEntries(['sessionStart', 'userPromptSubmitted', 'postToolUse', 'subagentStart', 'agentStop'].map(event => [
    event, [{ type: 'command', command: [o.node, o.cli, 'hook', 'copilot', event, ...(o.global ? ['--global'] : [])].map(quote).join(' '), timeoutSec: 3 }],
  ]));
  return [
    { file: (o.global ? '.copilot' : '.github') + '/hooks/context-machine-memory.json', content: JSON.stringify({ version: 1, hooks }, null, 2) + '\n' },
    { file: (o.global ? '.copilot' : '.github') + '/skills/context-machine-memory/SKILL.md', content: installedSkill(o) },
    { file: (o.global ? '.copilot' : '.github') + '/agents/context-machine-memory.agent.md', content: copilotAgent(o.node, o.cli) },
  ];
}

// Never follow links in an installer-owned path, including a dangling final link.
function safeFile(root: string, relative: string): string {
  let current = root;
  for (const part of relative.split('/')) {
    current = path.join(current, part);
    try {
      if (fs.lstatSync(current).isSymbolicLink()) throw new Error('Unsafe installation path');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }
  return current;
}

function read(file: string): string | null {
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || stat.nlink !== 1) throw new Error('Expected regular installation file');
    return fs.readFileSync(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

function write(file: string, content: string, replace: boolean): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temp, content, { flag: 'wx', mode: 0o600 });
    if (replace) fs.renameSync(temp, file);
    else fs.linkSync(temp, file);
  } finally {
    try { fs.unlinkSync(temp); } catch { /* already removed */ }
  }
}

function inspect(o: CopilotSetupOptions) {
  const root = fs.realpathSync(o.cwd);
  const items = entries(o);
  for (const item of items) safeFile(root, item.file);
  const statePath = safeFile(root, stateFile);
  const raw = read(statePath);
  let state: State = { owned: {} };
  if (raw !== null) {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || !('owned' in parsed) ||
        !parsed.owned || typeof parsed.owned !== 'object' || Array.isArray(parsed.owned)) throw new Error('Invalid installation state');
    const owned = parsed.owned as Record<string, unknown>;
    if (Object.entries(owned).some(([file, digest]) => !items.some(item => item.file === file) ||
        typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest))) throw new Error('Invalid installation state');
    state = { owned: owned as Record<string, string> };
  }
  return { root, items, statePath, state, raw };
}

export function setupCopilotContextMemory(o: CopilotSetupOptions): string[] {
  const { root, items, statePath, state, raw } = inspect(o);
  const next: State = { owned: { ...state.owned } };
  const pending: { file: string; content: string; previous: string | null }[] = [];
  for (const item of items) {
    const file = safeFile(root, item.file);
    const existing = read(file);
    if (existing !== null && existing !== item.content && hash(existing) !== state.owned[item.file])
      throw new Error('Existing or edited file preserved: ' + item.file);
    if (existing !== item.content) {
      pending.push({ file, content: item.content, previous: existing });
      next.owned[item.file] = hash(item.content);
    }
  }
  const stateContent = JSON.stringify(next, null, 2) + '\n';
  const changes = pending.map(item => item.file);
  if (raw !== stateContent) changes.push(statePath);
  if (o.dryRun) return changes;
  const written: typeof pending = [];
  try {
    for (const item of pending) { write(item.file, item.content, item.previous !== null); written.push(item); }
    if (raw !== stateContent) write(statePath, stateContent, raw !== null);
  } catch (error) {
    for (const item of written.reverse()) {
      try {
        if (item.previous === null) fs.unlinkSync(item.file);
        else write(item.file, item.previous, true);
      } catch { /* preserve original failure */ }
    }
    throw error;
  }
  return changes;
}

export function uninstallCopilotContextMemory(o: CopilotSetupOptions): string[] {
  const { root, items, statePath, state, raw } = inspect(o);
  if (raw === null) return [];
  const remaining: State = { owned: {} };
  const remove: string[] = [];
  for (const item of items) {
    const digest = state.owned[item.file];
    if (!digest) continue;
    const file = safeFile(root, item.file);
    const content = read(file);
    if (content === null) continue;
    if (hash(content) !== digest) remaining.owned[item.file] = digest;
    else remove.push(file);
  }
  const retain = Object.keys(remaining.owned).length > 0;
  const changes = [...remove, statePath];
  if (!o.dryRun) {
    for (const file of remove) fs.unlinkSync(file);
    if (retain) write(statePath, JSON.stringify(remaining, null, 2) + '\n', true);
    else fs.unlinkSync(statePath);
  }
  return changes;
}

export function doctorCopilotContextMemory(o: CopilotSetupOptions): { ok: boolean; issues: string[] } {
  try {
    const { root, items } = inspect(o);
    const issues = items.filter(item => read(safeFile(root, item.file)) !== item.content)
      .map(item => 'Missing or changed: ' + item.file);
    return { ok: issues.length === 0, issues };
  } catch (error) {
    return { ok: false, issues: [error instanceof Error ? error.message : 'Invalid installation'] };
  }
}
