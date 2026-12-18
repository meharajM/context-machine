import { describe, expect, it } from 'vitest';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { handleHook, isResumePrompt } from '../context-memory/hooks.js';
import { enrollWorkspace, inspectWorkspace } from '../context-memory/workspace.js';
import { ContextMemoryStore } from '../context-memory/store.js';
import { ContextMemoryService } from '../context-memory/service.js';

describe('ContextMemory resume hooks', () => {
  it('recognizes explicit resume requests with follow-up instructions', () => {
    for (const prompt of ['Continue where I left off. Summarize unverified changes.',
      'Continue the previous task.', 'Resume the previous work.', 'Pick up where we left off.',
      'contextualize', 'Contextualize this project. Show the next action.', 'context resume\ncontext resume']) {
      expect(isResumePrompt(prompt)).toBe(true);
    }
    for (const prompt of ['Continue writing a poem', 'Resume formatting the file', 'Explain how to continue', 'Contextualize this paragraph']) {
      expect(isResumePrompt(prompt)).toBe(false);
    }
  });
  it('requests delegated work only for an enrolled parent with a safe session ID', () => {
    const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'context-memory-start-')));
    const repo = join(tmp, 'repo');
    const home = join(tmp, 'private');
    try {
      execFileSync('git', ['init', '-q', repo]);
      enrollWorkspace(repo, home);
      const payload = { hook_event_name: 'SessionStart', session_id: 'parent-1', cwd: repo };
      for (const client of ['codex', 'claude', 'copilot']) {
        const output = handleHook(client, 'SessionStart', payload, home);
        expect(output).toContain('context-machine-memory subagent');
        expect(output).toContain('ContextEngine MCP first');
        expect(output).toContain('Parent client: ' + client);
        expect(output).toContain('Parent session: parent-1');
        expect(handleHook(client, 'SessionStart', { ...payload, session_id: 'bad; command' }, home)).toBe('');
        expect(handleHook(client, 'SessionStart', { ...payload, agent_id: 'child' }, home)).toBe('');
      }
    } finally { rmSync(tmp, { recursive: true, force: true }); }
  });
  it('asks for a task when contextualizing an enrolled project without saved work', () => {
    const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'context-memory-empty-')));
    const repo = join(tmp, 'repo');
    const home = join(tmp, 'private');
    try {
      execFileSync('git', ['init', '-q', repo]);
      enrollWorkspace(repo, home);
      for (const client of ['codex', 'claude']) {
        const output = handleHook(client, 'UserPromptSubmit', {
          hook_event_name: 'UserPromptSubmit', session_id: 'new', cwd: repo, prompt: 'contextualize'
        }, home);
        expect(JSON.parse(output).hookSpecificOutput.additionalContext).toContain('ask the user what they want to continue');
      }
    } finally { rmSync(tmp, { recursive: true, force: true }); }
  });
  it('injects only on explicit requests in an enrolled worktree and flags drift', () => {
    const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'context-memory-hook-')));
    const repo = join(tmp, 'repo');
    const other = join(tmp, 'other');
    const home = join(tmp, 'private');
    try {
      for (const dir of [repo, other]) execFileSync('git', ['init', '-q', dir]);
      writeFileSync(join(repo, 'file.ts'), 'old');
      const ws = enrollWorkspace(repo, home);
      const scope = { repoId: ws.repoId, worktreeId: ws.worktreeId, branch: ws.branch };
      const store = new ContextMemoryStore(home);
      try {
        new ContextMemoryService(store).start(scope, { goal: 'Finish retry handling', paths: ['file.ts'] },
          { client: 'claude', sessionId: 'old' }, inspectWorkspace(repo, ['file.ts']).fingerprint);
      } finally { store.close(); }
      writeFileSync(join(repo, 'file.ts'), 'changed');
      const payload = { hook_event_name: 'UserPromptSubmit', session_id: 'new', cwd: repo, prompt: 'continue' };
      for (const client of ['codex', 'claude']) {
        const output = handleHook(client, 'UserPromptSubmit', payload, home);
        expect(JSON.parse(output).hookSpecificOutput.additionalContext).toContain('file.ts');
        expect(JSON.parse(output).hookSpecificOutput.additionalContext).toContain('context-machine-memory subagent');
        expect(JSON.parse(output).hookSpecificOutput.additionalContext).toContain('Finish retry handling');
        const contextualized = handleHook(client, 'UserPromptSubmit', { ...payload, prompt: 'contextualize' }, home);
        expect(JSON.parse(contextualized).hookSpecificOutput.additionalContext).toContain('Finish retry handling');
        expect(handleHook(client, 'UserPromptSubmit', { ...payload, prompt: 'continue writing a poem' }, home)).toBe('');
        expect(handleHook(client, 'UserPromptSubmit', { ...payload, agent_id: 'child' }, home)).toBe('');
        expect(handleHook(client, 'Stop', payload, home)).toBe('');
      }
      expect(() => handleHook('codex', 'UserPromptSubmit', { ...payload, cwd: other }, home)).toThrow();
    } finally { rmSync(tmp, { recursive: true, force: true }); }
  });
  it.each(['codex', 'claude', 'copilot'])('captures distinct successful root edits once for %s', client => {
    const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'context-memory-edits-')));
    const repo = join(tmp, 'repo');
    const home = join(tmp, 'home');
    execFileSync('git', ['init', '-q', repo]);
    const ws = enrollWorkspace(repo, home);
    const scope = { repoId: ws.repoId, worktreeId: ws.worktreeId, branch: ws.branch };
    const source = { client, sessionId: 'root' };
    const store = new ContextMemoryStore(home);
    try {
      const edit = client === 'copilot'
        ? { sessionId: 'root', toolName: 'create', toolArgs: { path: 'a.ts' }, toolResult: { resultType: 'success' } }
        : { session_id: 'root', tool_name: client === 'codex' ? 'apply_patch' : 'Edit',
            tool_input: client === 'codex' ? { command: '*** Begin Patch\n*** Add File: a.ts\n+x\n*** End Patch' } : { file_path: 'a.ts' },
            tool_response: client === 'codex' ? 'Success. Updated the following files:\nA a.ts' : {} };
      const send = (overrides: Record<string, unknown>) => handleHook(client, 'PostToolUse',
        { hook_event_name: 'PostToolUse', cwd: repo, ...edit, ...overrides }, home);
      send({ parent_agent_id: 'parent' });
      send(client === 'copilot' ? { toolResult: { resultType: 'failure' } } : { tool_response: { is_error: true } });
      send({ session_id: 'bad; command' });
      expect(store.listTasks(scope)).toEqual([]);
      for (const id of ['first', 'first', 'second']) send(client === 'copilot' ? { toolUseId: id } : { tool_use_id: id });
      const task = store.getBinding(scope, source)!;
      expect(task.provisional).toBe(true);
      expect(store.observations(scope, task.id).map(o => o.payload.path)).toEqual(['a.ts', 'a.ts']);
    } finally { store.close(); rmSync(tmp, { recursive: true, force: true }); }
  });
  it.each(['claude', 'codex', 'copilot'])('isolates edits after ambiguous resumes and new-task prompts in %s', client => {
    const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'context-memory-selection-')));
    const repo = join(tmp, 'repo');
    const home = join(tmp, 'home');
    execFileSync('git', ['init', '-q', repo]);
    const ws = enrollWorkspace(repo, home);
    const scope = { repoId: ws.repoId, worktreeId: ws.worktreeId, branch: ws.branch };
    const source = { client, sessionId: 'new-root' };
    const store = new ContextMemoryStore(home);
    const prompt = (prompt: string, eventId?: string) => handleHook(client, 'UserPromptSubmit',
      { hook_event_name: 'UserPromptSubmit', session_id: source.sessionId, cwd: repo, prompt, event_id: eventId }, home);
    const edit = (id: string) => handleHook(client, 'PostToolUse',
      { hook_event_name: 'PostToolUse', session_id: source.sessionId, cwd: repo, tool_name: 'Edit',
        tool_use_id: id, tool_input: { file_path: 'new.ts' } }, home);
    try {
      const service = new ContextMemoryService(store);
      const old = service.start(scope, { goal: 'Old goal' }, { ...source, sessionId: 'other' }, {});
      service.start(scope, { goal: 'Another goal' }, { ...source, sessionId: 'another' }, {});
      prompt('Resume the previous task.');
      edit('before-choice');
      edit('still-ambiguous');
      expect(store.listTasks(scope)).toHaveLength(2);
      service.resume(scope, source, old.id);
      prompt('New task: handle a separate issue.');
      edit('new-work');
      const fresh = store.getBinding(scope, source)!;
      expect(fresh.provisional).toBe(true);
      expect(fresh.id).not.toBe(old.id);
      expect(store.getRecovery(scope, old.id)).toEqual([]);
      prompt('New task: handle a separate issue.');
      edit('after-replay');
      expect(store.getBinding(scope, source)?.id).toBe(fresh.id);
      expect(service.start(scope, { goal: 'Separate issue' }, source, {}).id).toBe(fresh.id);
      prompt('New task: handle a separate issue.', 'separate-event');
      expect(store.getBinding(scope, source)).toBeUndefined();
      edit('another-task');
      const another = store.getBinding(scope, source)!;
      prompt('New task: handle a separate issue.', 'separate-event');
      expect(store.getBinding(scope, source)?.id).toBe(another.id);
      prompt('New task: rotate api_key=first-canary-secret');
      edit('secret-canary');
      const redacted = store.getBinding(scope, source)!;
      prompt('New task: rotate api_key=second-canary-secret');
      expect(store.getBinding(scope, source)?.id).toBe(redacted.id);
    } finally { store.close(); rmSync(tmp, { recursive: true, force: true }); }
  });
  it('records only bounded paths for bound sessions and clears them on checkpoint', () => {
    const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'context-memory-recovery-')));
    const repo = join(tmp, 'repo');
    const home = join(tmp, 'private');
    try {
      execFileSync('git', ['init', '-q', repo]);
      const ws = enrollWorkspace(repo, home);
      const scope = { repoId: ws.repoId, worktreeId: ws.worktreeId, branch: ws.branch };
      const source = { client: 'claude', sessionId: 'bound' };
      const store = new ContextMemoryStore(home);
      try {
        const service = new ContextMemoryService(store);
        const task = service.start(scope, { goal: 'Fix retry' }, source, {});
        const payload = { hook_event_name: 'PostToolUse', session_id: 'bound', cwd: repo,
          tool_name: 'Edit', tool_input: { file_path: join(repo, 'retry.ts') }, tool_response: 'private output' };
        expect(handleHook('claude', 'PostToolUse', payload, home)).toBe('');
        handleHook('claude', 'PostToolUse', { ...payload, session_id: 'unbound', tool_input: { file_path: 'other.ts' } }, home);
        handleHook('claude', 'PostToolUse', { ...payload, tool_input: { file_path: '../outside.ts' } }, home);
        handleHook('claude', 'PostToolUse', { ...payload, tool_input: { file_path: '.env' } }, home);
        expect(store.getRecovery(scope, task.id)).toEqual(['retry.ts']);
        const output = handleHook('claude', 'UserPromptSubmit', {
          hook_event_name: 'UserPromptSubmit', session_id: 'bound', cwd: repo, prompt: 'continue'
        }, home);
        expect(output).toContain('Unverified change: retry.ts');
        expect(output).not.toContain('private output');
        service.checkpoint(scope, task.id, task.revision, 'event1', { done: ['Updated retry'] }, source, {});
        expect(store.getRecovery(scope, task.id)).toEqual(['retry.ts']);
        const acknowledged = store.observations(scope, task.id).map(o => o.id);
        service.checkpoint(scope, task.id, task.revision + 1, 'event2', {}, source, {}, [], acknowledged);
        expect(store.getRecovery(scope, task.id)).toEqual([]);
      } finally { store.close(); }
    } finally { rmSync(tmp, { recursive: true, force: true }); }
  });

});
