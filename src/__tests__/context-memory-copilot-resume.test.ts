import { afterEach, expect, test } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseCopilotHook } from '../context-memory/adapters/copilot.js';
import { handleHook } from '../context-memory/hooks.js';
import { ContextMemoryService } from '../context-memory/service.js';
import { ContextMemoryStore } from '../context-memory/store.js';
import { enrollWorkspace, inspectWorkspace } from '../context-memory/workspace.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'context-memory-copilot-resume-')));
  roots.push(root);
  const repo = join(root, 'repo');
  const home = join(root, 'home');
  execFileSync('git', ['init', '-q', repo]);
  writeFileSync(join(repo, 'src.ts'), 'old');
  const ws = enrollWorkspace(repo, home);
  const scope = { repoId: ws.repoId, worktreeId: ws.worktreeId, branch: ws.branch };
  const store = new ContextMemoryStore(home);
  return { repo, home, scope, store, service: new ContextMemoryService(store),
    start: { hook_event_name: 'SessionStart', session_id: 'new-root', cwd: repo } };
}

test('normalizes native initial prompts and ignores child identities', () => {
  expect(parseCopilotHook({ sessionId: 'root', cwd: '/repo', initialPrompt: 'Continue.' }, 'sessionStart'))
    .toEqual({ event: 'SessionStart', sessionId: 'root', cwd: '/repo', prompt: 'Continue.' });
  expect(parseCopilotHook({ hook_event_name: 'SessionStart', session_id: 'root', cwd: '/repo',
    initial_prompt: 'Resume work.', parent_agent_id: 'child' })?.child).toBe(true);
  expect(parseCopilotHook({ hook_event_name: 'UserPromptSubmitted', session_id: 'root',
    cwd: '/repo', prompt: 'Continue.' })?.event).toBe('UserPromptSubmit');
});

test('explicit initial resume injects a brief and binds the actual root session', () => {
  const f = fixture();
  try {
    const task = f.service.start(f.scope, { goal: 'Repair retry', paths: ['src.ts'] },
      { client: 'copilot', sessionId: 'old-root' }, inspectWorkspace(f.repo, ['src.ts']).fingerprint);
    writeFileSync(join(f.repo, 'src.ts'), 'changed');
    for (const payload of [
      { ...f.start, initial_prompt: 'Continue where I left off. Summarize changes.' },
      { sessionId: 'new-root', cwd: f.repo, initialPrompt: 'Resume the previous task.' },
      { sessionId: 'new-root', cwd: f.repo, source: 'resume' },
    ]) {
      const output = JSON.parse(handleHook('copilot', 'sessionStart', payload, f.home)).additionalContext;
      expect(output).toContain('Parent session: new-root');
      expect(output).toContain('Repair retry');
      expect(output).toContain('src.ts');
      expect(f.store.getBinding(f.scope, { client: 'copilot', sessionId: 'new-root' })?.id).toBe(task.id);
    }
  } finally { f.store.close(); }
});

test('does not bind on generic, malformed, child or mismatched starts', () => {
  const f = fixture();
  try {
    f.service.start(f.scope, { goal: 'Private goal' }, { client: 'copilot', sessionId: 'old' }, {});
    for (const payload of [
      { ...f.start, initial_prompt: 'Continue writing a poem.' },
      { sessionId: 'new-root', cwd: f.repo, source: 'resume', initialPrompt: 'Write a poem.' },
      { ...f.start, source: 'resume', initial_prompt: 'x'.repeat(8193) },
      { ...f.start, prompt: 'Continue.' },
      { ...f.start, initial_prompt: 'Continue.', agent_id: 'child' },
      { ...f.start, initial_prompt: 'Continue.', parentAgentId: 'parent' },
      { ...f.start, initial_prompt: 'Continue.', session_id: 'bad; command' },
      { ...f.start, initial_prompt: 'Continue.', hook_event_name: 'PostToolUse' },
    ]) {
      const output = handleHook('copilot', 'sessionStart', payload, f.home);
      expect(output).not.toContain('Private goal');
      expect(f.store.getBinding(f.scope, { client: 'copilot', sessionId: 'new-root' })).toBeUndefined();
    }
  } finally { f.store.close(); }
});

test('ambiguous resume offers choices without binding or recording prompts', () => {
  const f = fixture();
  try {
    f.service.start(f.scope, { goal: 'First task' }, { client: 'copilot', sessionId: 'old-1' }, {});
    f.service.start(f.scope, { goal: 'Second task' }, { client: 'copilot', sessionId: 'old-2' }, {});
    const output = JSON.parse(handleHook('copilot', 'SessionStart', {
      ...f.start, initial_prompt: 'Continue. Do not store this prompt.',
    }, f.home)).additionalContext;
    expect(output).toContain('First task');
    expect(output).toContain('Second task');
    expect(output).not.toContain('Do not store this prompt');
    expect(f.store.getBinding(f.scope, { client: 'copilot', sessionId: 'new-root' })).toBeUndefined();
  } finally { f.store.close(); }
});

test('a successful root edit creates recovery without a model checkpoint', () => {
  const f = fixture();
  try {
    const edit = { sessionId: 'new-root', cwd: f.repo, toolName: 'create', toolArgs: { path: 'src.ts' } };
    handleHook('copilot', 'postToolUse', { ...edit, agentId: 'child' }, f.home);
    expect(f.store.listTasks(f.scope)).toHaveLength(0);
    handleHook('copilot', 'postToolUse', edit, f.home);
    handleHook('copilot', 'postToolUse', edit, f.home);
    const task = f.store.getBinding(f.scope, { client: 'copilot', sessionId: 'new-root' });
    expect(task?.snapshot.goal).toBe('Goal not captured yet');
    expect(f.store.listTasks(f.scope)).toHaveLength(1);
    expect(f.store.getRecovery(f.scope, task!.id)).toEqual(['src.ts']);
    const brief = JSON.parse(handleHook('copilot', 'sessionStart', {
      sessionId: 'another-root', cwd: f.repo, initialPrompt: 'Continue.',
    }, f.home)).additionalContext;
    expect(brief).toContain('Unverified change: src.ts');
  } finally { f.store.close(); }
});

test('only the enrolled memory helper receives delegation guidance', () => {
  const f = fixture();
  try {
    const event = { sessionId: 'root', cwd: f.repo, agentName: 'context-machine-memory' };
    expect(JSON.parse(handleHook('copilot', 'subagentStart', event, f.home)).additionalContext)
      .toContain('parent client and session ID');
    expect(handleHook('copilot', 'subagentStart', { ...event, agentName: 'other' }, f.home)).toBe('');
  } finally { f.store.close(); }
});

test('delivers active chat resumes after an earlier session start without repeating the initial prompt', () => {
  const f = fixture();
  try {
    f.service.start(f.scope, { goal: 'Repair retry' }, { client: 'copilot', sessionId: 'old' }, {});
    const start = { sessionId: 'root', cwd: f.repo, initialPrompt: 'Continue.' };
    expect(handleHook('copilot', 'sessionStart', start, f.home)).toContain('Repair retry');
    handleHook('copilot', 'userPromptSubmitted', { ...start, prompt: 'Continue.' }, f.home);
    expect(handleHook('copilot', 'postToolUse', start, f.home)).toBe('');
    handleHook('copilot', 'userPromptSubmitted', { ...start, prompt: 'Continue where I left off.' }, f.home);
    expect(handleHook('copilot', 'postToolUse', start, f.home)).toContain('Repair retry');
    expect(handleHook('copilot', 'postToolUse', start, f.home)).toBe('');
  } finally { f.store.close(); }
});

test('replaying a new-task event preserves a later pending resume delivery', () => {
  const f = fixture();
  try {
    f.service.start(f.scope, { goal: 'Resume this goal' }, { client: 'copilot', sessionId: 'other' }, {});
    const session = { sessionId: 'root', cwd: f.repo };
    const start = { ...session, eventId: 'new-1', prompt: 'New task: separate work.' };
    handleHook('copilot', 'userPromptSubmitted', start, f.home);
    handleHook('copilot', 'userPromptSubmitted', { ...session, prompt: 'Continue.' }, f.home);
    handleHook('copilot', 'userPromptSubmitted', start, f.home);
    expect(handleHook('copilot', 'postToolUse', session, f.home)).toContain('Resume this goal');
    expect(handleHook('copilot', 'postToolUse', session, f.home)).toBe('');
  } finally { f.store.close(); }
});
