import { z } from 'zod/v4';
import { redactText } from './redact.js';
import { safeRelativePath } from './workspace.js';

const text = z.string().trim().min(1).max(400).refine(s => redactText(s) === s);
const handle = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
const applicability = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('project') }).strict(),
  z.object({ kind: z.literal('branch') }).strict(),
  z.object({ kind: z.literal('worktree') }).strict(),
  z.object({ kind: z.literal('task') }).strict(),
  z.object({ kind: z.literal('path'), value: z.string().refine(safeRelativePath) }).strict(),
]);
const proposalSchema = z.object({
  topic: handle, choice: text, reason: text.optional(), replaces: handle.optional(), evidence: z.array(z.string().uuid()).max(5).optional(),
  appliesTo: applicability.optional(), kind: z.literal('instruction').optional(),
}).strict();

export type Proposal = z.infer<typeof proposalSchema>;
export type DecisionOrigin = { worktreeId: string; worktreeName?: string; branch: string; taskId: string };
export type DecisionContext = { worktreeId: string; branch: string; taskId: string; paths?: string[] };
export type Decision = Proposal & {
  id: string;
  status: 'proposed' | 'recorded' | 'accepted' | 'rejected' | 'superseded';
  source: { client: string; sessionId: string };
  origin?: DecisionOrigin;
  reviewedAt?: string;
  evidenceRecords?: { id: string; kind: string; payload: Record<string, string> }[];
};

export function validateProposals(value: unknown): Proposal[] {
  return z.array(proposalSchema).max(5).parse(value);
}

export function addProposals(existing: Decision[], proposals: Proposal[], source: Decision['source'], newId: () => string,
  evidence: { id: string; kind: string; payload: Record<string, string> }[] = [], origin?: DecisionOrigin, known: Decision[] = []): Decision[] {
  const result = existing.map(d => ({ ...d }));
  for (const p of proposals) {
    const previous = p.replaces ? [...result, ...known].find(d => d.id === p.replaces) : undefined;
    if (p.replaces && (!previous || previous.topic !== p.topic || !isActiveDecision(previous)))
      throw new Error('Invalid predecessor');
    const records = (p.evidence ?? []).map(id => {
      const record = evidence.find(e => e.id === id);
      if (!record) throw new Error('Evidence unavailable');
      return record;
    });
    const decision: Decision = { ...p, appliesTo: p.appliesTo ?? (p.kind === 'instruction' ? { kind: 'project' } : { kind: 'task' }),
      id: newId(), status: 'proposed', source, origin, evidenceRecords: records };
    if (previous && !decisionConflicts(decision, [previous]).length) throw new Error('Replacement scope does not overlap');
    if (p.kind === 'instruction' && !decisionConflicts(decision, [...result, ...known]).length) decision.status = 'recorded';
    result.push(decision);
  }
  if (result.length > 100) throw new Error('Decision limit reached');
  return result;
}

const pathContains = (parent: string, child: string) => child === parent || child.startsWith(parent + '/');

export function decisionApplies(decision: Decision, context: DecisionContext): boolean {
  const scope = decision.appliesTo ?? { kind: 'project' as const };
  if (scope.kind === 'project') return true;
  if (scope.kind === 'path') return (context.paths ?? []).some(p => pathContains(scope.value, p) || pathContains(p, scope.value));
  if (!decision.origin) return false;
  if (scope.kind === 'branch') return decision.origin.branch === context.branch;
  if (scope.kind === 'worktree') return decision.origin.worktreeId === context.worktreeId;
  return decision.origin.taskId === context.taskId;
}

function scopesOverlap(a: Decision, b: Decision): boolean {
  const left = a.appliesTo ?? { kind: 'project' as const };
  const right = b.appliesTo ?? { kind: 'project' as const };
  if (left.kind === 'project' || right.kind === 'project') return true;
  if (left.kind === 'path' && right.kind === 'path')
    return pathContains(left.value, right.value) || pathContains(right.value, left.value);
  if (left.kind !== right.kind || !a.origin || !b.origin) return true;
  if (left.kind === 'branch') return a.origin.branch === b.origin.branch;
  if (left.kind === 'worktree') return a.origin.worktreeId === b.origin.worktreeId;
  if (left.kind === 'task') return a.origin.taskId === b.origin.taskId;
  return true;
}

export function isActiveDecision(d: Decision): boolean {
  return d.status === 'accepted' || d.status === 'recorded';
}

export function decisionConflicts(decision: Decision, existing: Decision[]): Decision[] {
  const unique = [...new Map(existing.map(d => [d.id, d])).values()];
  return unique.filter(d => d.id !== decision.id && isActiveDecision(d) && d.topic === decision.topic &&
    (d.choice !== decision.choice || decision.replaces === d.id) && scopesOverlap(decision, d));
}

export function describeDecision(d: Decision) {
  const origin = d.origin && {
    branch: redactText(d.origin.branch),
    worktree: redactText(d.origin.worktreeName || d.origin.worktreeId.slice(0, 12)),
    worktreeId: d.origin.worktreeId,
    taskId: d.origin.taskId,
  };
  return { id: d.id, topic: d.topic, choice: d.choice, reason: d.reason, status: d.status, kind: d.kind ?? 'decision',
    appliesTo: d.appliesTo ?? { kind: 'project' }, origin };
}

export type ReviewAction = 'accept' | 'reject' | 'override' | 'keep-both';

export function resolveDecision(existing: Decision[], id: string, action: ReviewAction): Decision[] {
  const result = existing.map(d => ({ ...d }));
  const decision = result.find(d => d.id === id);
  if (!decision || decision.status !== 'proposed') throw new Error('Proposal unavailable');
  const conflicts = decisionConflicts(decision, result);
  if (action === 'accept' && conflicts.length) throw new Error('Decision requires conflict review');
  if ((action === 'override' || action === 'keep-both') && !conflicts.length) throw new Error('Conflict changed');
  if (action === 'override') {
    for (const conflict of conflicts) conflict.status = 'superseded';
  }
  decision.status = action === 'reject' ? 'rejected' : 'accepted';
  decision.reviewedAt = new Date().toISOString();
  return result;
}
