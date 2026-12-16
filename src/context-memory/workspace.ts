import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { redactText } from './redact.js';

export interface Workspace {
  repoId: string;
  worktreeId: string;
  root: string;
  branch: string;
  head: string | null;
  fingerprint: Record<string, string | null>;
}

const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const git = (cwd: string, args: string[]) => execFileSync('git', ['-C', cwd, ...args], {
  encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 1500, maxBuffer: 1024 * 1024,
}).trim();

function optionalGit(cwd: string, args: string[]): string | null {
  try { return git(cwd, args) || null; } catch { return null; }
}

export function safeRelativePath(file: string): boolean {
  return redactText(file) === file && file.length > 0 && file.length <= 300 && !file.includes('\\') &&
    !path.isAbsolute(file) && !/[\x00-\x1f]/.test(file) &&
    file.split('/').every(part => part !== '' && part !== '.' && part !== '..') &&
    !file.split('/').some(part => /^(?:\.env(?:\..*)?|\.git|.*\.(?:pem|key|p12|pfx))$/i.test(part));
}

export function fingerprintFile(root: string, file: string): string | null {
  if (!safeRelativePath(file)) throw new Error('Invalid relative path');
  const target = path.join(root, file);
  try {
    // Reject symlinks in every component, including the final file.
    let current = root;
    for (const part of file.split('/')) {
      current = path.join(current, part);
      if (fs.lstatSync(current).isSymbolicLink()) return null;
    }
    const fd = fs.openSync(target, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.size > 256 * 1024) return null;
      const data = Buffer.alloc(stat.size);
      const read = fs.readSync(fd, data, 0, data.length, 0);
      if (read !== stat.size) return null;
      return hash(data);
    } finally { fs.closeSync(fd); }
  } catch { return null; }
}

export function inspectWorkspace(cwd: string, paths: string[] = []): Workspace {
  const real = fs.realpathSync(cwd);
  const top = optionalGit(real, ['rev-parse', '--show-toplevel']);
  if (!top) throw new Error('Context Machine Memory requires a Git worktree');
  const root = fs.realpathSync(top);
  const common = git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  const repoId = hash(fs.realpathSync(common));
  const worktreeId = hash(root);
  const branch = optionalGit(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']) ?? '(detached)';
  const head = optionalGit(root, ['rev-parse', '--verify', 'HEAD']);
  if (paths.length > 12) throw new Error('Too many paths');
  const fingerprint: Record<string, string | null> = Object.create(null);
  for (const file of paths) fingerprint[file] = fingerprintFile(root, file);
  return { repoId, worktreeId, root, branch, head, fingerprint };
}

function inside(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}

function canonicalFuture(input: string): string {
  const absolute = path.resolve(input.replace(/^~(?=\/|$)/, os.homedir()));
  try {
    fs.lstatSync(absolute);
    return fs.realpathSync(absolute);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    try {
      if (fs.lstatSync(absolute).isSymbolicLink()) throw new Error('Dangling symlink in path');
    } catch (check) {
      if ((check as NodeJS.ErrnoException).code !== 'ENOENT') throw check;
    }
  }
  const parent = path.dirname(absolute);
  if (parent === absolute) throw new Error('Invalid path');
  return path.join(canonicalFuture(parent), path.basename(absolute));
}

function legacyRoots(): string[] {
  const roots = ['~/.contextengine', '~/.config/rclone'];
  const config = path.join(os.homedir(), '.contextengine.json');
  try {
    const data: unknown = JSON.parse(fs.readFileSync(config, 'utf8'));
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid legacy configuration');
    const root = (data as { root?: unknown }).root;
    if (root !== undefined && (typeof root !== 'string' || !root.trim())) throw new Error('Invalid legacy root');
    if (typeof root === 'string') roots.push(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('Cannot validate legacy configuration');
  }
  if (process.env.CONTEXT_ENGINE_ROOT) roots.push(process.env.CONTEXT_ENGINE_ROOT);
  return roots;
}

export function assertPrivateHome(home: string, root: string): void {
  const target = canonicalFuture(home);
  const protectedRoots = [root, ...legacyRoots()].map(canonicalFuture);
  if (protectedRoots.some(item => inside(item, target) || inside(target, item))) {
    throw new Error('Context Machine Memory home overlaps a project or sync directory');
  }
  if (fs.existsSync(home)) {
    const stat = fs.lstatSync(home);
    if (stat.isSymbolicLink() || !stat.isDirectory() || (stat.mode & 0o077) !== 0) {
      throw new Error('Context Machine Memory home must be a private directory');
    }
  }
}

function enrollmentFile(home: string): string {
  return path.join(home, 'enrolled.json');
}

function readEnrollments(home: string): string[] {
  try {
    const file = enrollmentFile(home);
    if (fs.lstatSync(file).isSymbolicLink()) throw new Error('Unsafe enrollment file');
    const data: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!Array.isArray(data) || !data.every(x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x))) {
      throw new Error('Invalid enrollment file');
    }
    return data;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
}

export function enrollWorkspace(cwd: string, home: string): Workspace {
  const workspace = inspectWorkspace(cwd);
  assertPrivateHome(home, workspace.root);
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  if (fs.lstatSync(home).isSymbolicLink()) throw new Error('Unsafe Context Machine Memory home');
  const entries = readEnrollments(home);
  if (!entries.includes(workspace.worktreeId)) {
    const temp = path.join(home, 'enrolled-' + process.pid + '-' + Math.random().toString(36).slice(2));
    try {
      fs.writeFileSync(temp, JSON.stringify([...entries, workspace.worktreeId]), { mode: 0o600, flag: 'wx' });
      fs.renameSync(temp, enrollmentFile(home));
    } finally { try { fs.unlinkSync(temp); } catch { /* already renamed */ } }
  }
  return workspace;
}

export function assertEnrolled(workspace: Workspace, home: string): void {
  assertPrivateHome(home, workspace.root);
  if (!readEnrollments(home).includes(workspace.worktreeId)) throw new Error('Workspace not enrolled');
}
