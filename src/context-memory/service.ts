import { z } from 'zod/v4';
import * as path from 'node:path';
import { redactText } from './redact.js';
import { safeRelativePath, inspectWorkspace, fingerprintFile } from './workspace.js';
import { ContextMemoryStore, type Scope, type Source, type Snapshot, type Delta, type Task } from './store.js';
import { renderBrief, renderProjectRules } from './brief.js';
import { decisionApplies, isActiveDecision, validateProposals } from './decisions.js';

const prose = z.string().trim().min(1).max(400);
const lines = z.array(prose).max(5);
const deltaSchema = z.object({
  goal: prose.optional(),
  constraints: lines.optional(), done: lines.optional(), decisions: lines.optional(), avoid: lines.optional(),
  checks: z.array(z.object({ name: prose, result: z.enum(['passed', 'failed', 'unknown']) }).strict()).max(5).optional(),
  blocker: prose.nullable().optional(), next: prose.nullable().optional(),
  paths: z.array(z.string().max(400).refine(safeRelativePath)).max(12).optional(),
}).strict();

export function validateDelta(input: unknown): Delta {
  let serialized: string;
  try { serialized = JSON.stringify(input); } catch { throw new Error('Invalid checkpoint'); }
  if (!serialized || Buffer.byteLength(serialized) > 8192) throw new Error('Invalid checkpoint size');
  const result = deltaSchema.safeParse(input);
  if (!result.success) throw new Error('Invalid checkpoint');
  const clean = (value: unknown): unknown => {
    if (typeof value === 'string') return redactText(value);
    if (Array.isArray(value)) return value.map(clean);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clean(v)]));
    return value;
  };
  const sanitized = deltaSchema.safeParse(clean(result.data));
  if (!sanitized.success) throw new Error('Invalid checkpoint');
  return sanitized.data;
}

export class ContextMemoryService {
  constructor(private readonly store: ContextMemoryStore) {}

  start(scope: Scope, snapshot: unknown, source: Source, fingerprint: unknown): Task {
    const clean = validateDelta(snapshot);
    if (!clean.goal) throw new Error('Goal required');
    return this.store.createTask(scope, clean as Snapshot, source, fingerprint);
  }

  checkpoint(scope: Scope, id: string, revision: number, eventId: string, delta: unknown, source: Source, fingerprint: unknown, proposals: unknown = [], acknowledged: unknown = []): Task {
    if (!Number.isSafeInteger(revision) || revision < 1 || !/^[a-zA-Z0-9_-]{1,100}$/.test(eventId)) throw new Error('Invalid checkpoint handle');
    return this.store.checkpoint(scope, id, revision, eventId, validateDelta(delta), source, fingerprint, validateProposals(proposals), z.array(z.string().uuid()).max(256).refine(a => new Set(a).size === a.length).parse(acknowledged));
  }

  bound(scope: Scope, source: Source): Task | undefined {
    const task = this.store.getBinding(scope, source);
    return task?.state === 'finished' ? undefined : task;
  }

  resume(scope: Scope, source: Source, id?: string): { task?: Task; choices?: { id: string; title: string; branch: string; worktree: string }[]; count?: number } {
    let task = id ? this.store.getTask(scope, id) : this.store.getBinding(scope, source);
    if (id && (!task || task.state === 'finished')) throw new Error('Task unavailable');
    if (task?.state === 'finished') task = undefined;
    if (!task) {
      const candidates = this.store.listTasks(scope).filter(t => t.state !== 'finished');
      if (candidates.length > 1) return { choices: candidates.slice(0, 3).map(t => {
        const saved = t.lastScope ?? t.scope;
        return { id: t.id, title: redactText(t.snapshot.goal).slice(0, 80), branch: redactText(saved.branch),
          worktree: redactText(saved.worktreeName || saved.worktreeId.slice(0, 12)) };
      }), count: candidates.length };
      task = candidates[0];
    }
    if (task) this.store.bind(scope, task.id, source);
    return { task };
  }

  list(scope: Scope): Task[] { return this.store.listTasks(scope); }
  finish(scope: Scope, id: string): Task { return this.store.finish(scope, id); }
  forget(scope: Scope, id: string): void { this.store.forget(scope, id); }
}

export { renderBrief };

function applicableRules(scope: Scope, store: ContextMemoryStore, root: string, cwd: string, task?: Task) {
  const relative = path.relative(root, path.resolve(cwd)).split(path.sep).join('/');
  const context = { worktreeId: scope.worktreeId, branch: scope.branch, taskId: task?.id ?? '',
    paths: [...(task?.snapshot.paths ?? []), ...(relative ? [relative] : [])] };
  return store.projectRules(scope).filter(d =>
    (isActiveDecision(d) || d.status === 'proposed') && decisionApplies(d, context));
}

export function renderStartupRules(scope: Scope, store: ContextMemoryStore, root: string, cwd: string): string {
  const hasPathRules = store.projectRules(scope).some(d =>
    (isActiveDecision(d) || d.status === 'proposed') && d.appliesTo?.kind === 'path');
  return renderProjectRules(applicableRules(scope, store, root, cwd), hasPathRules);
}

export function renderCurrentBrief(task: Task, store: ContextMemoryStore, cwd: string, home?: string): string {
  const current = inspectWorkspace(cwd, task.snapshot.paths ?? [], home);
  const previous = task.fingerprint as Record<string, string | null> | null;
  const drift = Object.keys(current.fingerprint).filter(p => !previous || current.fingerprint[p] !== previous[p]);
  const observations = store.observations(task.scope, task.id);
  if (observations.some(o => o.kind === 'capture_incomplete')) drift.unshift('Capture incomplete: observation limit reached; inspect current files and rerun checks.');
  drift.push(...observations.filter(o => o.kind === 'file_changed').map(o => 'Unverified change: ' + o.payload.path));
  const checks = [...(task.checkEvidence ?? [])];
  for (const o of observations.filter(o => o.kind === 'check_result')) {
    const p = o.payload;
    checks.push({ name: p.name, result: p.result as 'passed' | 'failed',
      fingerprint: JSON.parse(p.fingerprint), head: p.head || null });
  }
  const evidence = new Map(checks.map(c => [c.name, c]));
  const display = [...evidence.values()].map(c => {
    const paths = Object.entries(c.fingerprint);
    const fresh = !!c.head && c.head === current.head && paths.length > 0 &&
      paths.every(([p, hash]) => hash !== null && safeRelativePath(p) && fingerprintFile(current.root, p) === hash);
    return { name: c.name, result: c.result, freshness: fresh ? 'tracked files unchanged' : 'historical or unknown' };
  });
  const scope = { ...task.scope, worktreeId: current.worktreeId,
    branch: current.branch === '(detached)' ? '(detached):' + current.head : current.branch,
  };
  const rules = applicableRules(scope, store, current.root, cwd, task);
  return renderBrief(task, drift, display, observations.length ? {
    pending: observations.length, incomplete: observations.some(o => o.kind === 'capture_incomplete'),
  } : undefined, rules);
}
