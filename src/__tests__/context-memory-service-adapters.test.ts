import { describe, expect, it } from 'vitest';
import { parseClaudeHook, formatClaudeHook } from '../context-memory/adapters/claude.js';
import { parseCodexHook, formatCodexHook } from '../context-memory/adapters/codex.js';

describe('native command hooks', () => {
  for (const [parse, format] of [[parseClaudeHook, formatClaudeHook], [parseCodexHook, formatCodexHook]] as const) {
    it('accepts bounded envelopes and ignores tool responses', () => {
      expect(parse(null)).toBeNull();
      expect(parse({ hook_event_name: 'Bogus', session_id: 'a', cwd: '/repo' })).toBeNull();
      expect(parse({ hook_event_name: 'PostToolUse', session_id: 'a', cwd: '/repo', agent_id: 'child',
        tool_name: 'Edit', tool_input: { file_path: 'x.ts' }, tool_response: 'private' }))
        .toEqual({ event: 'PostToolUse', sessionId: 'a', cwd: '/repo', child: true, toolName: 'Edit', paths: ['x.ts'] });
      expect(JSON.parse(format('UserPromptSubmit', 'brief')).hookSpecificOutput.additionalContext).toBe('brief');
      expect(format('Stop', 'brief')).toBe('');
    });
  }
});
