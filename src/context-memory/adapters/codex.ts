import { parseClaudeHook, type NormalizedHook } from './claude.js';
export type { NormalizedHook } from './claude.js';

// Codex shares the common command-hook envelope with Claude Code.
export function parseCodexHook(input: unknown): NormalizedHook | null {
  const hook = parseClaudeHook(input);
  if (hook?.toolName !== 'apply_patch') return hook;
  const response = (input as Record<string, unknown>).tool_response;
  // PostToolUse itself signals completion on hosts that omit the result.
  if (response === undefined) return hook;
  const successText = (value: unknown) => typeof value === 'string' &&
    /^Success\. Updated the following files:(?:\r?\n|$)/.test(value);
  if (response && typeof response === 'object' && !Array.isArray(response)) {
    const fields = response as Record<string, unknown>;
    const metadata = fields.metadata as Record<string, unknown> | undefined;
    const status = metadata?.exit_code ?? fields.exit_code;
    if (status !== undefined ? status !== 0 : fields.success !== true && !successText(fields.output))
      hook.failed = true;
  } else if (!successText(response)) hook.failed = true;
  return hook;
}

export function formatCodexHook(event: string, context: string): string {
  if (!context || !['SessionStart', 'UserPromptSubmit', 'PostToolUse'].includes(event)) return '';
  return JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: context } });
}
