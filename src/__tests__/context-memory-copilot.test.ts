import { expect, test } from 'vitest';
import { formatCopilotHook, parseCopilotHook } from '../context-memory/adapters/copilot.js';

test('normalizes VS Code and Copilot CLI hook envelopes', () => {
  const input = { session_id: 's1', cwd: '/repo', hook_event_name: 'PostToolUse',
    tool_name: 'Edit', tool_input: { filePath: 'src/app.ts' } };
  const expected = { event: 'PostToolUse', sessionId: 's1', cwd: '/repo', toolName: 'Edit', paths: ['src/app.ts'] };
  expect(parseCopilotHook(input)).toEqual(expected);
  expect(parseCopilotHook({ sessionId: 's1', cwd: '/repo', toolName: 'Edit', toolArgs: { path: 'src/app.ts' } }, 'postToolUse')).toEqual(expected);
  expect(parseCopilotHook({ sessionId: 's1', cwd: '/repo', toolName: 'create', toolCallId: 'call-1',
    toolArgs: '{"path":"src/app.ts","content":"private"}' }, 'postToolUse'))
    .toEqual({ ...expected, toolName: 'create', nativeEventId: 'call-1' });
  expect(parseCopilotHook({ sessionId: 's1', cwd: '/repo', toolName: 'create', toolArgs: '{broken' },
    'postToolUse')?.paths).toBeUndefined();
  expect(parseCopilotHook({ sessionId: 's1', cwd: '/repo', toolName: 'apply_patch',
    toolArgs: '*** Begin Patch\n*** Update File: src/app.ts\n+private content\n*** End Patch' }, 'postToolUse'))
    .toEqual({ event: 'PostToolUse', sessionId: 's1', cwd: '/repo', toolName: 'apply_patch', paths: ['src/app.ts'] });
  expect(parseCopilotHook({ ...input, agent_id: 'child' })?.child).toBe(true);
  expect(parseCopilotHook({ ...input, session_id: '' })).toBeNull();
  expect(parseCopilotHook({ ...input, hook_event_name: 'unknown' })).toBeNull();
});

test('only emits context on supported Copilot command events', () => {
  expect(JSON.parse(formatCopilotHook('SessionStart', 'brief'))).toEqual({ additionalContext: 'brief' });
  expect(JSON.parse(formatCopilotHook('postToolUse', 'brief'))).toEqual({ additionalContext: 'brief' });
  expect(formatCopilotHook('UserPromptSubmit', 'brief')).toBe('');
  expect(formatCopilotHook('userPromptSubmitted', 'brief')).toBe('');
});

test('builds a model-invocable delegated helper with a scoped CLI', async () => {
  const { copilotAgent } = await import('../context-memory/adapters/copilot.js');
  const agent = copilotAgent('/usr/bin/node', '/local path/context-memory.js');
  expect(agent).toContain('user-invocable: false');
  expect(agent).toContain('disable-model-invocation: false');
  expect(agent).toContain('contextengine/read_context');
  expect(agent).toContain('contextengine/search_context_topics');
  expect(agent).toContain("skills: ['context-machine-memory', 'contextengine']");
  expect(agent).toContain("'/usr/bin/node' '/local path/context-memory.js'");
});
