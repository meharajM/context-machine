import { z } from 'zod/v4';
import { redactText } from './redact.js';
import { safeRelativePath } from './workspace.js';
import { ContextMemoryStore, type Scope, type Source, type Snapshot, type Delta, type Task } from './store.js';
import { renderBrief } from './brief.js';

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

  checkpoint(scope: Scope, id: string, revision: number, eventId: string, delta: unknown, source: Source, fingerprint: unknown): Task {
    if (!Number.isSafeInteger(revision) || revision < 1 || !/^[a-zA-Z0-9_-]{1,100}$/.test(eventId)) throw new Error('Invalid checkpoint handle');
    return this.store.checkpoint(scope, id, revision, eventId, validateDelta(delta), source, fingerprint);
  }

  resume(scope: Scope, source: Source, id?: string): { task?: Task; choices?: { id: string; title: string }[]; count?: number } {
    let task = id ? this.store.getTask(scope, id) : this.store.getBinding(scope, source);
    if (id && (!task || task.state === 'finished')) throw new Error('Task unavailable');
    if (task?.state === 'finished') task = undefined;
    if (!task) {
      const candidates = this.store.listTasks(scope).filter(t => t.state !== 'finished');
      if (candidates.length > 1) return { choices: candidates.slice(0, 3).map(t => ({ id: t.id, title: redactText(t.snapshot.goal).slice(0, 80) })), count: candidates.length };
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
