import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { assertEnrolled, assertPrivateHome, enrollWorkspace, inspectWorkspace, safeRelativePath } from '../context-memory/workspace.js';
import { redactSnapshot, redactText } from '../context-memory/redact.js';

describe('context-memory workspace', () => {
  let temp: string;
  let repo: string;
  let home: string;
  beforeEach(() => {
    temp = fs.mkdtempSync(path.join(os.tmpdir(), 'context-memory-workspace-'));
    repo = path.join(temp, 'repo');
    home = path.join(temp, 'home');
    fs.mkdirSync(repo);
    execFileSync('git', ['init', '-q', repo]);
  });
  afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(temp, { recursive: true, force: true }); });

  it('isolates unrelated projects and rejects storage inside the checkout', () => {
    const sub = path.join(repo, 'src');
    fs.mkdirSync(sub);
    const first = enrollWorkspace(sub, home);
    expect(inspectWorkspace(repo).worktreeId).toBe(first.worktreeId);
    expect(() => assertEnrolled(first, home)).not.toThrow();
    const other = path.join(temp, 'other');
    fs.mkdirSync(other);
    execFileSync('git', ['init', '-q', other]);
    expect(() => assertEnrolled(inspectWorkspace(other), home)).toThrow();
    expect(() => enrollWorkspace(repo, path.join(repo, 'private'))).toThrow();
  });

  it('enrolls a folder without Git and resolves its subfolders without mixing projects', () => {
    const outside = path.join(temp, 'outside');
    fs.mkdirSync(outside);
    const sub = path.join(outside, 'src');
    fs.mkdirSync(sub);
    const first = enrollWorkspace(outside, home);
    const child = inspectWorkspace(sub, [], home);
    expect(child.root).toBe(fs.realpathSync(outside));
    expect(child.repoId).toBe(first.repoId);
    expect(child.branch).toBe('(folder)');
    expect(() => assertEnrolled(child, home)).not.toThrow();
    expect(inspectWorkspace(repo, [], home).repoId).not.toBe(first.repoId);
    const other = path.join(temp, 'other');
    fs.mkdirSync(other);
    expect(() => assertEnrolled(inspectWorkspace(other, [], home), home)).toThrow();
  });

  it('shares enrollment across worktrees and equivalent remote URLs', () => {
    const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { stdio: 'ignore' });
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.com', 'commit', '--allow-empty', '-qm', 'initial');
    const worktree = path.join(temp, 'feature');
    git('worktree', 'add', '-q', '-b', 'feature', worktree);
    const first = enrollWorkspace(repo, home);
    const linked = inspectWorkspace(worktree);
    expect(linked.repoId).toBe(first.repoId);
    expect(linked.worktreeId).not.toBe(first.worktreeId);
    expect(() => assertEnrolled(linked, home)).not.toThrow();
    git('remote', 'add', 'origin', 'git@example.com:team/project.git');
    const remote = enrollWorkspace(repo, home);
    const clone = path.join(temp, 'clone');
    execFileSync('git', ['init', '-q', clone]);
    execFileSync('git', ['-C', clone, 'remote', 'add', 'origin', 'https://example.com/team/project.git']);
    const equivalent = inspectWorkspace(clone);
    expect(equivalent.repoId).toBe(remote.repoId);
    expect(() => assertEnrolled(equivalent, home)).not.toThrow();
  });

  it('fingerprints changes without following symlinks or reading secrets', () => {
    fs.writeFileSync(path.join(repo, 'file.ts'), 'one');
    fs.writeFileSync(path.join(temp, 'outside'), 'private');
    fs.symlinkSync(path.join(temp, 'outside'), path.join(repo, 'link'));
    const before = inspectWorkspace(repo, ['file.ts', 'link']);
    fs.writeFileSync(path.join(repo, 'file.ts'), 'two');
    const after = inspectWorkspace(repo, ['file.ts']);
    expect(before.fingerprint['file.ts']).not.toBe(after.fingerprint['file.ts']);
    expect(before.fingerprint.link).toBeNull();
    expect(safeRelativePath('../outside')).toBe(false);
    expect(safeRelativePath('C:/Users/private.ts')).toBe(false);
    expect(safeRelativePath('.env.local')).toBe(false);
    expect(() => inspectWorkspace(repo, ['../outside'])).toThrow();
  });

  it('rejects overlap in both directions with projects and configured legacy roots', () => {
    const userHome = path.join(temp, 'user');
    fs.mkdirSync(userHome);
    vi.stubEnv('HOME', userHome);
    vi.stubEnv('CONTEXT_ENGINE_ROOT', path.join(temp, 'env-root'));
    const legacy = path.join(temp, 'configured-root');
    fs.writeFileSync(path.join(userHome, '.contextengine.json'), JSON.stringify({ root: legacy }));
    expect(() => assertPrivateHome(path.join(legacy, 'private'), repo)).toThrow();
    expect(() => assertPrivateHome(temp, repo)).toThrow();
    expect(() => assertPrivateHome(path.join(temp, 'env-root', 'private'), repo)).toThrow();
    expect(() => assertPrivateHome(path.join(repo, 'private'), repo)).toThrow();
    expect(() => assertPrivateHome(home, repo)).not.toThrow();
  });

  it('resolves symlink ancestors and fails closed for dangling links or invalid config', () => {
    const userHome = path.join(temp, 'user');
    fs.mkdirSync(userHome);
    vi.stubEnv('HOME', userHome);
    const link = path.join(temp, 'alias');
    fs.symlinkSync(repo, link);
    expect(() => assertPrivateHome(path.join(link, 'private'), repo)).toThrow();
    const dangling = path.join(temp, 'dangling');
    fs.symlinkSync(path.join(temp, 'missing'), dangling);
    expect(() => assertPrivateHome(path.join(dangling, 'private'), repo)).toThrow();
    fs.writeFileSync(path.join(userHome, '.contextengine.json'), '{bad');
    expect(() => assertPrivateHome(home, repo)).toThrow();
  });

  it('redacts nested secrets, URLs and personal paths', () => {
    const result = redactSnapshot({ text: 'password=secret123', nested: ['https://private.example/key', '/Users/name/project'] });
    expect(JSON.stringify(result)).not.toMatch(/secret123|private\.example|Users\/name/);
    expect(redactText('normal project text')).toBe('normal project text');
  });
});
