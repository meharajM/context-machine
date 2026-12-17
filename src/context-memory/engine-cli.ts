import { loadConfig } from '../config.js';
import { initContext } from '../tools/context/init.js';
import { readContextTool } from '../tools/context/read.js';
import { searchContextTopics } from '../tools/context/search.js';
import { appendCapture } from '../tools/context/append.js';
import { logAgentOutcome } from '../tools/context/log.js';
import { compactTopic } from '../tools/context/compact.js';
import { proposeContextPatch } from '../tools/context/propose.js';
import { listPendingPatchesTool } from '../tools/context/list.js';
import { rejectContextPatch } from '../tools/context/reject.js';
import { applyContextPatch } from '../tools/context/apply.js';
import { undoContextPatch } from '../tools/context/undo.js';

export async function runEngine(args: string[], input: () => Record<string, unknown>): Promise<string> {
  const [action, project, value] = args;
  if (!project || !/^[\w.-]{1,200}$/.test(project) || project === '.' || project === '..')
    throw new Error('A valid project name is required');
  const config = await loadConfig();
  const field = (data: Record<string, unknown>, key: string, max = 8192): string => {
    const text = data[key];
    if (typeof text !== 'string' || !text.trim() || text.length > max) throw new Error('Invalid ' + key);
    return text;
  };
  const topic = () => {
    if (!value || value.length > 200 || /[\\/\r\n]/.test(value) || value.includes('..')) throw new Error('Invalid topic');
    return value;
  };
  if (action === 'read' || (action === 'search' && value)) {
    try {
      return action === 'read' ? await readContextTool(config, project, value) : await searchContextTopics(config, project, value!);
    } catch (error) {
      if (error instanceof Error && error.message.startsWith('No context for ')) return 'No shared context found for this project.';
      throw error;
    }
  }
  if (action === 'init') return initContext(config, project);
  if (action === 'append') return appendCapture(config, project, topic(), field(input(), 'text'));
  if (action === 'log') {
    const data = input();
    return logAgentOutcome(config, project, field(data, 'sessionId', 200), topic(), field(data, 'outcome'));
  }
  if (action === 'propose') {
    const data = input();
    return proposeContextPatch(config, field(data, 'sessionId', 200), project, field(data, 'content', 200000));
  }
  if (action === 'list') return listPendingPatchesTool(config, project);
  if (args.includes('--confirm')) {
    if (action === 'compact') return compactTopic(config, project, topic(), field(input(), 'summary'));
    if (action === 'undo') return undoContextPatch(config, project);
    if ((action === 'apply' || action === 'reject') && value && /^patch-\d+-[a-z0-9]{6}$/.test(value))
      return action === 'apply' ? applyContextPatch(config, project, value) : rejectContextPatch(config, project, value);
  }
  throw new Error('Invalid engine command or missing confirmation');
}
