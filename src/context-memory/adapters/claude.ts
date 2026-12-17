export type NormalizedHook = {
  event: string;
  sessionId: string;
  cwd: string;
  prompt?: string;
  toolName?: string;
  paths?: string[];
  nativeEventId?: string;
  failed?: boolean;
  child?: boolean;
};

const events = new Set(['SessionStart', 'UserPromptSubmit', 'PostToolUse', 'PreCompact', 'PostCompact', 'Stop', 'SessionEnd']);

// Codex sends the patch itself in tool_input.command. Retain header paths only.
function patchPaths(command: unknown): string[] {
  if (typeof command !== 'string' || command.length > 262144) return [];
  const lines = command.split(/\r?\n/);
  if (lines[0] !== '*** Begin Patch' || !lines.includes('*** End Patch')) return [];
  const paths = new Set<string>();
  for (const line of lines) {
    if (line === '*** End Patch') break;
    const match = /^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/.exec(line);
    if (match && match[1].length <= 4096 && !/[\x00-\x1f\x7f]/.test(match[1])) paths.add(match[1]);
    if (paths.size > 64) return [];
  }
  return [...paths];
}

export function parseClaudeHook(input: unknown): NormalizedHook | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const data = input as Record<string, unknown>;
  if (typeof data.hook_event_name !== 'string' || !events.has(data.hook_event_name) ||
      typeof data.session_id !== 'string' || !data.session_id || data.session_id.length > 200 ||
      typeof data.cwd !== 'string' || !data.cwd || data.cwd.length > 4096) return null;
  const result: NormalizedHook = { event: data.hook_event_name, sessionId: data.session_id, cwd: data.cwd };
  if (data.agent_id || data.agent_type || data.parent_agent_id || data.parentAgentId) result.child = true;
  if (typeof data.tool_use_id === 'string' && /^[A-Za-z0-9_.:-]{1,200}$/.test(data.tool_use_id))
    result.nativeEventId = data.tool_use_id;
  const response = data.tool_response;
  if (response && typeof response === 'object') {
    const fields = response as Record<string, unknown>;
    if (fields.is_error || fields.error || fields.success === false ||
        (fields.exit_code !== undefined && fields.exit_code !== 0) ||
        (fields.resultType !== undefined && fields.resultType !== 'success')) result.failed = true;
  }
  if (typeof data.prompt === 'string' && data.prompt.length <= 8192) result.prompt = data.prompt;
  if (typeof data.tool_name === 'string' && data.tool_name.length <= 100) result.toolName = data.tool_name;
  if (data.tool_input && typeof data.tool_input === 'object') {
    const toolInput = data.tool_input as Record<string, unknown>;
    const path = toolInput.file_path;
    if (data.tool_name === 'apply_patch') result.paths = patchPaths(toolInput.command);
    else if (typeof path === 'string' && path.length <= 4096) result.paths = [path];
  }
  return result;
}

export function formatClaudeHook(event: string, context: string): string {
  if (!context || !['SessionStart', 'UserPromptSubmit', 'PostToolUse'].includes(event)) return '';
  return JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: context } });
}
