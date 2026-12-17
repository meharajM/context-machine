import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join, relative, isAbsolute } from 'node:path';

const node = '__CONTEXT_MEMORY_NODE__';
const cli = '__CONTEXT_MEMORY_CLI__';
const redactorSha256 = '__CONTEXT_MEMORY_REDACTOR_SHA256__';
const digest = text => createHash('sha256').update(text).digest('hex');
const isNewTask = text => /^(?:new task\b|start (?:a )?new task\b|switch to (?:a )?new task\b)/i.test(text.trim());
const isResume = text => /^(?:continue(?: where (?:i|we) left off| (?:the|my|our|this) (?:previous |last |same )?(?:task|work|project))?|resume(?: (?:my |the |our |this )?(?:previous |last |same )?(?:task|work|project))?|pick up where (?:i|we) left off)(?:[.!](?:\s|$)|\s*$)/i.test(text.trim());

async function loadRedactor() {
  try {
    const bytes = await readFile(join(dirname(cli), 'redact.js'));
    if (digest(bytes) !== redactorSha256) return;
    // Import the verified bytes so replacing the file after the read cannot change what runs.
    const { redactText } = await import('data:text/javascript;base64,' + bytes.toString('base64'));
    if (typeof redactText === 'function') return redactText;
  } catch { /* Capture requires the verified companion. */ }
}

export default {
  id: 'context-machine-memory',
  async setup(ctx) {
    const redactText = await loadRedactor();
    const pending = new Map();
    const children = new Map();
    const seen = new Map();
    const roots = new Map();
    const directory = ctx.location.directory;
    const run = (args, input) => new Promise(resolve => {
      const child = execFile(node, [cli, ...args], {
        cwd: directory, timeout: 1500, maxBuffer: 65536,
      }, (error, stdout) => resolve(error ? null : stdout));
      child.stdin.on('error', () => {});
      child.stdin.end(input === undefined ? undefined : JSON.stringify(input));
    });
    const hook = (event, payload) => run(['hook', 'opencode', event], payload);
    const payload = (event, session, extra) => ({
      hook_event_name: event, session_id: session, cwd: directory, ...extra,
    });
    const isRoot = async session => {
      if (typeof session !== 'string' || !/^[A-Za-z0-9_.:-]{1,200}$/.test(session)) return false;
      if (!roots.has(session)) {
        const check = ctx.session.get({ sessionID: session }).then(info => !info.parentID, () => false);
        roots.set(session, check);
        if (roots.size > 256) roots.delete(roots.keys().next().value);
      }
      return await roots.get(session);
    };
    const resume = async (session, prompt) => {
      if (typeof prompt !== 'string') return;
      const prior = seen.get(session);
      if (prior && isNewTask(prompt)) {
        const old = children.get(session);
        children.delete(session);
        if (old?.id) void ctx.session.interrupt({ sessionID: old.id }).catch(() => {});
      }
      const current = children.get(session);
      if (current) current.notified = undefined;
      seen.set(session, digest(prompt));
      pending.delete(session);
      if (seen.size > 256) seen.delete(seen.keys().next().value);
      if (!isResume(prompt)) return;
      const output = await hook('UserPromptSubmit', payload('UserPromptSubmit', session, { prompt }));
      try {
        const brief = JSON.parse(output).hookSpecificOutput.additionalContext;
        if (typeof brief === 'string') pending.set(session, brief);
      } catch { /* No enrolled task. */ }
      if (pending.size > 256) pending.delete(pending.keys().next().value);
    };
    await ctx.session.hook('prompt', async event => {
      if (await isRoot(event.sessionID)) await resume(event.sessionID, event.prompt.text);
    });
    await ctx.session.hook('context', async event => {
      if (event.agent === 'context-machine-memory' || !await isRoot(event.sessionID)) return;
      const guidance = (await run(['guidance', '--client', 'opencode', '--session', event.sessionID]))?.trim();
      if (guidance?.startsWith('Project memory, stored guidance.') && !event.system.some(item => item.text === guidance))
        event.system.push({ type: 'text', text: guidance });
      // Initial CLI prompts can be admitted before the project plugin activates.
      const user = event.messages?.findLast(message => message.role === 'user');
      const text = typeof user?.content === 'string' ? user.content :
        Array.isArray(user?.content) ? user.content.filter(part => part.type === 'text').map(part => part.text).join(' ') : undefined;
      // Background results are synthetic user-role messages, never new user tasks.
      const synthetic = user?.metadata?.source === 'subagent' || text?.trimStart().startsWith('<background-result');
      if (synthetic && !children.has(event.sessionID)) return;
      if (!seen.has(event.sessionID) && !synthetic && typeof text === 'string') await resume(event.sessionID, text);
      if (!children.has(event.sessionID)) {
        const state = { session: event.sessionID, id: undefined, status: 'pending', paths: new Set(), checks: new Map(), idle: false };
        children.set(event.sessionID, state);
        if (children.size > 256) children.delete(children.keys().next().value);
        // Queue the helper without delaying the main agent's provider request.
        void (async () => {
          try {
            if (await run(['list', '--client', 'opencode', '--session', event.sessionID]) === null) {
              state.status = 'disabled';
              return;
            }
            await ctx.permission.assert({ sessionID: event.sessionID, agent: event.agent, action: 'subagent',
              resources: ['context-machine-memory'], save: ['context-machine-memory'] });
            if (children.get(event.sessionID) !== state) return;
            const child = await ctx.session.create({ parentID: event.sessionID, title: 'Context Machine Memory',
              agent: 'context-machine-memory', model: event.model });
            state.id = child.id;
            if (children.get(event.sessionID) !== state) {
              void ctx.session.interrupt({ sessionID: child.id }).catch(() => {});
              return;
            }
            const instruction = typeof text === 'string' && isResume(text)
              ? 'Resume the task explicitly requested by the parent.'
              : 'Look up only the existing parent binding with bound. Start a new task only when the parent supplies a concise goal.';
            if (children.get(event.sessionID) !== state) {
              void ctx.session.interrupt({ sessionID: child.id }).catch(() => {});
              return;
            }
            await ctx.session.prompt({ sessionID: child.id, text:
              'Use the context-machine-memory skill. Parent session ID: ' + event.sessionID + '. ' + instruction +
              ' Save a concise checkpoint when the parent supplies a milestone. ' +
              'Return the task ID and revision. Do not inspect unrelated files.' });
            if (children.get(event.sessionID) !== state) {
              void ctx.session.interrupt({ sessionID: child.id }).catch(() => {});
              return;
            }
            state.status = 'ready';
            if (state.idle) await flush(state);
          } catch { state.status = 'failed'; }
        })();
      }
      const state = children.get(event.sessionID);
      const helper = state?.id;
      const helperRef = typeof helper === 'string' && /^[A-Za-z0-9_.:-]{1,200}$/.test(helper) ? helper : undefined;
      if (state?.status === 'pending' && state.notified !== 'pending') {
        state.notified = 'pending';
        event.system.push({ type: 'text', text: 'A Context Machine Memory helper is being prepared when permitted. Continue without waiting or launching another helper.' });
      } else if (helperRef && state.status === 'ready' && state.notified !== 'ready') {
        state.notified = 'ready';
        event.system.push({ type: 'text', text: 'Context Machine Memory has a background helper. Continue without waiting or running Context Machine Memory commands. Send concise decisions, verified checks and next actions at meaningful milestones using the subagent tool with sessionID ' + helperRef + '.' });
      } else if (state?.status === 'failed' && state.notified !== 'failed') {
        state.notified = 'failed';
        event.system.push({ type: 'text', text: 'The Context Machine Memory helper could not start. Continue the task. If the user explicitly requests a save, use the context-machine-memory skill manually.' });
      }
      const brief = pending.get(event.sessionID);
      if (brief) {
        pending.delete(event.sessionID);
        event.system.push({ type: 'text', text: brief });
      }
    });
    const flush = async state => {
      if (!redactText || children.get(state.session) !== state || state.status !== 'ready' || !state.id || (!state.paths.size && !state.checks.size)) return;
      const paths = [...state.paths].filter(p => redactText(p) === p);
      const checks = [];
      state.paths.clear();
      state.checks.clear();
      try {
        await ctx.session.prompt({ sessionID: state.id, delivery: 'queue', text:
          'Checkpoint observed progress for the parent session. Data: ' + JSON.stringify({ paths, checks }) +
          '. Use the selected task ID and latest revision. Record only verified facts; do not assume other tests passed.' });
      } catch {
        for (const file of paths) state.paths.add(file);
        for (const check of checks) state.checks.set(check.name, check.result);
      }
    };
    await ctx.session.hook('experimental.idle', event => {
      const state = children.get(event.sessionID);
      if (!state) return;
      state.idle = true;
      void flush(state);
    });
    await ctx.tool.hook('execute.after', async event => {
      if (!redactText || event.status !== 'completed' || event.agent === 'context-machine-memory') return;
      const state = children.get(event.sessionID);
      if (!state || state.status === 'disabled' || state.status === 'failed') return;
      const command = event.tool === 'shell' && typeof event.input?.command === 'string' ? event.input.command.trim() : '';
      const test = /^(node --test|npm test|npm run test|pnpm test|pnpm run test|yarn test|bun test)(?:\s+[\w./-]+)*$/.exec(command);
      const exit = event.result?.output?.exitCode;
      if (state && test && Number.isSafeInteger(exit)) {
        if (redactText(command) === command && command.length <= 160 && (state.checks.size < 5 || state.checks.has(command))) state.checks.set(command, exit === 0 ? 'passed' : 'failed');
        state.idle = false;
        void run(['observe-check', '--client', 'opencode', '--session', event.sessionID],
          { name: command, result: exit === 0 ? 'passed' : 'failed' });
      }
      const patch = event.tool === 'patch'  || event.tool === 'apply_patch';
      const files = patch && typeof event.input?.patchText === 'string' && event.input.patchText.length <= 262144
        ? [...event.input.patchText.matchAll(/^\*\*\* (?:Add File|Delete File|Update File|Move to): (.+)$/gm)].map(m => m[1])
        : ['write', 'edit'].includes(event.tool) ? [event.input?.path] : [];
      const safe = [...new Set(files)].filter(file => typeof file === 'string' && file.length <= 4096)
        .map(file => isAbsolute(file) ? relative(directory, file) : file)
        .filter(file => redactText(file) === file && file.length > 0 && file.length <= 300 && !file.split('/').some(part =>
          !part || part === '.' || part === '..' || /^(?:\.env(?:\..*)?|\.git|.*\.(?:pem|key|p12|pfx))$/i.test(part)) && !/[\\\x00-\x1f]/.test(file))
        .slice(0, 12);
      if (state) {
        state.idle = false;
        for (const file of safe) if (state.paths.size < 12) state.paths.add(file);
      }
      if (safe.length) {
        const command = ['*** Begin Patch', ...safe.map(file => '*** Update File: ' + file), '*** End Patch'].join('\n');
        void hook('PostToolUse', payload('PostToolUse', event.sessionID, {
          tool_name: 'apply_patch', tool_input: { command },
        }));
      }
    });
  },
};
