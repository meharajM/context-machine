import { parseClaudeHook, type NormalizedHook } from './claude.js';
export type { NormalizedHook } from './claude.js';

// Codex shares the common command-hook envelope with Claude Code.
export function parseCodexHook(input: unknown): NormalizedHook | null {
  return parseClaudeHook(input);
}

export function formatCodexHook(event: string, context: string): string {
  if (!context || !['SessionStart', 'UserPromptSubmit', 'PostToolUse'].includes(event)) return '';
  return JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: context } });
}
