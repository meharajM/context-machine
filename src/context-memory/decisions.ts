import { z } from 'zod/v4';
import { redactText } from './redact.js';

const text = z.string().trim().min(1).max(400).refine(s => redactText(s) === s);
const handle = z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
const proposalSchema = z.object({
  topic: handle, choice: text, reason: text.optional(), replaces: handle.optional(), evidence: z.array(z.string().uuid()).max(5).optional(),
}).strict();

export type Proposal = z.infer<typeof proposalSchema>;
export type Decision = Proposal & {
  id: string;
  status: 'proposed' | 'accepted' | 'rejected' | 'superseded';
  source: { client: string; sessionId: string };
  reviewedAt?: string;
  evidenceRecords?: { id: string; kind: string; payload: Record<string, string> }[];
};

export function validateProposals(value: unknown): Proposal[] {
  return z.array(proposalSchema).max(5).parse(value);
}

export function addProposals(existing: Decision[], proposals: Proposal[], source: Decision['source'], newId: () => string,
  evidence: { id: string; kind: string; payload: Record<string, string> }[] = []): Decision[] {
  const result = existing.map(d => ({ ...d }));
  for (const p of proposals) {
    const previous = p.replaces ? result.find(d => d.id === p.replaces) : undefined;
    if (p.replaces && (!previous || previous.topic !== p.topic || previous.status !== 'accepted'))
      throw new Error('Invalid predecessor');
    if (!p.replaces && result.some(d => d.topic === p.topic && d.status === 'accepted'))
      throw new Error('Replacement required');
    const records = (p.evidence ?? []).map(id => {
      const record = evidence.find(e => e.id === id);
      if (!record) throw new Error('Evidence unavailable');
      return record;
    });
    result.push({ ...p, id: newId(), status: 'proposed', source, evidenceRecords: records });
  }
  if (result.length > 100) throw new Error('Decision limit reached');
  return result;
}

export function resolveDecision(existing: Decision[], id: string, action: 'accept' | 'reject'): Decision[] {
  const result = existing.map(d => ({ ...d }));
  const decision = result.find(d => d.id === id);
  if (!decision || decision.status !== 'proposed') throw new Error('Proposal unavailable');
  if (action === 'accept') {
    const active = result.find(d => d.topic === decision.topic && d.status === 'accepted');
    if (active && active.id !== decision.replaces) throw new Error('Decision changed');
    if (decision.replaces && active?.id !== decision.replaces) throw new Error('Decision changed');
    if (active) active.status = 'superseded';
  }
  decision.status = action === 'accept' ? 'accepted' : 'rejected';
  decision.reviewedAt = new Date().toISOString();
  return result;
}
