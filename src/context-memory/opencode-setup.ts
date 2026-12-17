import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { installedSkill, type SetupOptions } from './setup.js';

type Options = Omit<SetupOptions, 'client'> & { client: 'opencode' };
type State = Record<string, string>;
const hash = (s: string) => createHash('sha256').update(s).digest('hex');

function files(options: Options) {
  const root = fs.realpathSync(options.cwd);
  if (!path.isAbsolute(options.node) || !path.isAbsolute(options.cli) || !path.isAbsolute(options.skill) ||
      !fs.existsSync(options.node) || !fs.existsSync(options.cli)) throw new Error('Invalid Context Machine Memory paths');
  const templates = path.resolve(path.dirname(options.skill), '../..', 'integrations/opencode');
  let plugin = fs.readFileSync(path.join(templates, 'context-memory.js'), 'utf8');
  const redactorPlaceholder = '__CONTEXT_MEMORY_REDACTOR_SHA256__';
  if (plugin.includes(redactorPlaceholder)) {
    try {
      const redactor = fs.readFileSync(path.join(path.dirname(options.cli), 'redact.js'));
      plugin = plugin.replace(redactorPlaceholder, createHash('sha256').update(redactor).digest('hex'));
    } catch { /* A source checkout without a built redactor leaves capture disabled. */ }
  }
  const quote = (s: string) => "'" + s.replace(/'/g, "'\\''") + "'";
  const command = [options.node, options.cli].map(quote).join(' ');
  const content: Record<string, string> = {
    [oGlobal(options) + '/plugins/context-machine-memory.js']: plugin
      .replace("'__CONTEXT_MEMORY_NODE__'", JSON.stringify(options.node))
      .replace("'__CONTEXT_MEMORY_CLI__'", JSON.stringify(options.cli))
      .replace("'__CONTEXT_MEMORY_SCOPE__'", JSON.stringify(options.global ? '--global' : '')),
    [oGlobal(options) + '/agents/context-machine-memory.md']: fs.readFileSync(path.join(templates, 'context-machine-memory.md'), 'utf8').replace('__CONTEXT_MEMORY_COMMAND__', command),
    [oGlobal(options) + '/skills/context-machine-memory/SKILL.md']: installedSkill(options),
  };
  const state = '.context-machine-memory-opencode-install.json';
  for (const relative of [...Object.keys(content), state]) {
    let current = root;
    for (const part of relative.split('/')) {
      current = path.join(current, part);
      try {
        const stat = fs.lstatSync(current);
        if (stat.isSymbolicLink() || (current === path.join(root, relative) && !stat.isFile()))
          throw new Error('Unsafe OpenCode installation path');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
  }
  return { root, content, state };
}

function oGlobal(options: Options): string {
  return options.global ? '.config/opencode' : '.opencode';
}

function write(file: string, content: string, replace = false) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temp, content, { mode: 0o600, flag: 'wx' });
    if (replace) fs.renameSync(temp, file);
    else fs.linkSync(temp, file);
  } finally { try { fs.unlinkSync(temp); } catch { /* already renamed */ } }
}

function change(options: Options, remove: boolean): string[] {
  const { root, content, state } = files(options);
  const stateFile = path.join(root, state);
  const previous: State = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : {};
  if (!previous || typeof previous !== 'object' || Array.isArray(previous) ||
      Object.entries(previous).some(([key, value]) => !(key in content) || typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)))
    throw new Error('Invalid OpenCode installation state');
  const next: State = { ...previous };
  const changes: string[] = [];
  const pending: { file: string; content: string; previous: string | null }[] = [];
  for (const [relative, expected] of Object.entries(content)) {
    const file = path.join(root, relative);
    const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    if (remove) {
      if (!previous[relative] || existing === null) delete next[relative];
      else if (hash(existing) === previous[relative]) {
        changes.push(file);
        delete next[relative];
      }
    } else if (existing === null || (existing !== expected && hash(existing) === previous[relative])) {
      changes.push(file);
      pending.push({ file, content: expected, previous: existing });
      next[relative] = hash(expected);
    } else if (existing !== expected) {
      throw new Error('Existing OpenCode file differs; preserve and review it first');
    }
  }
  const stateChanged = JSON.stringify(previous) !== JSON.stringify(next);
  if (stateChanged) changes.push(stateFile);
  if (options.dryRun) return changes;
  if (remove) {
    for (const file of changes.filter(f => f !== stateFile)) fs.unlinkSync(file);
    if (stateChanged) {
      if (Object.keys(next).length) write(stateFile, JSON.stringify(next, null, 2) + '\n', true);
      else if (fs.existsSync(stateFile)) fs.unlinkSync(stateFile);
    }
  } else {
    const written: typeof pending = [];
    try {
      for (const item of pending) { write(item.file, item.content, item.previous !== null); written.push(item); }
      if (stateChanged) write(stateFile, JSON.stringify(next, null, 2) + '\n', fs.existsSync(stateFile));
    } catch (error) {
      for (const item of written.reverse()) {
        try {
          if (item.previous === null) fs.unlinkSync(item.file);
          else write(item.file, item.previous, true);
        } catch { /* preserve failure */ }
      }
      throw error;
    }
  }
  return changes;
}

export const setupOpenCodeContextMemory = (options: Options) => change(options, false);
export const uninstallOpenCodeContextMemory = (options: Options) => change(options, true);
export function doctorOpenCodeContextMemory(options: Options): { ok: boolean; issues: string[] } {
  try {
    const { root, content } = files(options);
    const issues = Object.entries(content).filter(([relative, expected]) => {
      const file = path.join(root, relative);
      return !fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== expected;
    }).map(([relative]) => relative);
    return { ok: issues.length === 0, issues };
  } catch { return { ok: false, issues: ['Invalid OpenCode installation'] }; }
}
