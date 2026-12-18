import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, isAbsolute, win32 } from 'node:path';

const node = '__CONTEXT_MEMORY_NODE__';
const cli = '__CONTEXT_MEMORY_CLI__';
const redactorSha256 = '__CONTEXT_MEMORY_REDACTOR_SHA256__';
const scope = '__CONTEXT_MEMORY_SCOPE__';
const timeoutMs = 1500;
const digest = text => createHash('sha256').update(text).digest('hex');
const isNewTask = text => /^(?:new task\b|start (?:a )?new task\b|switch to (?:a )?new task\b)/i.test(text.trim());
const isBareResume = text => text.trim().split(/\s*\r?\n\s*/).every(line => /^(?:context resume|contextualize(?: (?:this|the|my|our) project)?|continue|resume)[.!]?$/i.test(line));
const isResume = text => text.trim().split(/\s*\r?\n\s*/).every(line => /^context resume[.!]?$/i.test(line)) || /^contextualize(?: (?:this|the|my|our) project)?(?:[.!](?:\s|$)|\s*$)/i.test(text.trim()) || /^(?:continue(?: where (?:i|we) left off| (?:the|my|our|this) (?:previous |last |same )?(?:task|work|project))?|resume(?: (?:my |the |our |this )?(?:previous |last |same )?(?:task|work|project))?|pick up where (?:i|we) left off)(?:[.!](?:\s|$)|\s*$)/i.test(text.trim());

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
    const resets = new Map();
    const roots = new Map();
    const started = new Set();
    const emptyResumes = new Set();
    const bareResumes = new Set();
    const directory = ctx.location.directory;
    const run = (args, input) => new Promise(resolve => {
      const child = execFile(node, [cli, ...args], {
        cwd: directory, timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 65536,
      }, (error, stdout) => resolve(error ? null : stdout));
      child.stdin.on('error', () => {});
      child.stdin.end(input === undefined ? undefined : JSON.stringify(input));
    });
    const hook = (event, payload) => run(['hook', 'opencode', event, ...(scope && scope !== '__CONTEXT_MEMORY_SCOPE__' ? [scope] : [])], payload);
    const payload = (event, session, extra) => ({
      hook_event_name: event, session_id: session, cwd: directory, ...extra,
    });
    const isRoot = async session => {
      if (typeof session !== 'string' || !/^[A-Za-z0-9_.:-]{1,200}$/.test(session)) return false;
      if (roots.has(session)) return roots.get(session);
      let timer;
      try {
        const info = await Promise.race([
          ctx.session.get({ sessionID: session }),
          new Promise(resolve => { timer = setTimeout(resolve, timeoutMs); }),
        ]);
        if (info?.id !== session) return false;
        const root = info.parentID == null;
        roots.set(session, root);
        if (roots.size > 256) roots.delete(roots.keys().next().value);
        return root;
      } catch { return false; }
      finally { clearTimeout(timer); }
    };
    const attachReceipt = (event, output) => {
      try {
        const receipt = JSON.parse(output);
        if (receipt?.recorded !== true || typeof receipt.id !== 'string' ||
            !/^[A-Za-z0-9_.:-]{1,200}$/.test(receipt.id) || !Number.isSafeInteger(receipt.revision) || receipt.revision < 1) return;
        if (event.result) event.result.metadata = { ...event.result.metadata, contextMachineMemory: { id: receipt.id, revision: receipt.revision } };
        return true;
      } catch { /* Failed or skipped capture has no receipt. */ }
    };
    const remember = (session, value) => {
      seen.set(session, value);
      if (seen.size > 256) seen.delete(seen.keys().next().value);
    };
    const applyReset = (session, reset, previous) => {
      if (!reset.attempt) reset.attempt = (async () => {
        await previous;
        if (resets.get(session) !== reset) return;
        const output = await hook('UserPromptSubmit', payload('UserPromptSubmit', session, {
          prompt: 'New task', event_id: reset.eventId ?? reset.hash,
        }));
        try {
          if (JSON.parse(output)?.reset === true && resets.get(session) === reset) {
            remember(session, { hash: reset.hash, eventId: reset.eventId });
            resets.delete(session);
          }
        } catch { /* Keep capture paused until the reset is acknowledged. */ }
      })().finally(() => { reset.attempt = undefined; });
      return reset.attempt;
    };
    const resume = async (session, prompt, messageID) => {
      if (typeof prompt !== 'string') return;
      emptyResumes.delete(session);
      if (isBareResume(prompt)) bareResumes.add(session);
      else bareResumes.delete(session);
      const prior = seen.get(session);
      const hash = digest(prompt);
      const newTask = isNewTask(prompt);
      const eventId = typeof messageID === 'string' && /^[A-Za-z0-9_.:-]{1,200}$/.test(messageID) ? messageID : undefined;
      const unresolved = resets.get(session);
      if (newTask) {
        const same = entry => entry?.hash === hash && (!eventId || !entry.eventId || entry.eventId === eventId);
        if (same(unresolved)) return applyReset(session, unresolved);
        if (!unresolved && same(prior)) return;
        const reset = { hash, eventId };
        resets.set(session, reset);
        pending.delete(session);
        const old = children.get(session);
        children.delete(session);
        if (old?.id) void ctx.session.interrupt({ sessionID: old.id }).catch(() => {});
        return applyReset(session, reset, unresolved?.attempt);
      }
      if (unresolved) {
        await applyReset(session, unresolved);
        if (resets.has(session)) return;
      }
      const current = children.get(session);
      if (current) current.notified = undefined;
      const intent = { hash, eventId };
      remember(session, intent);
      pending.delete(session);
      if (!isResume(prompt)) return;
      const output = await hook('UserPromptSubmit', payload('UserPromptSubmit', session, { prompt: 'Continue' }));
      if (resets.has(session) || seen.get(session) !== intent) return;
      try {
        const brief = JSON.parse(output).hookSpecificOutput.additionalContext;
        if (typeof brief === 'string') pending.set(session, brief);
      } catch { /* No enrolled task. */ }
      if (pending.size > 256) pending.delete(pending.keys().next().value);
    };
    await ctx.session.hook('prompt', async event => {
      if (event.metadata?.source !== 'subagent' && await isRoot(event.sessionID)) await resume(event.sessionID, event.prompt.text, event.messageID);
    });
    await ctx.session.hook('context', async event => {
      if (event.agent === 'context-machine-memory' || !await isRoot(event.sessionID)) return;
      if (!started.has(event.sessionID)) {
        const output = await hook('SessionStart', payload('SessionStart', event.sessionID, {}));
        try { if (JSON.parse(output)?.enrolled === true) started.add(event.sessionID); } catch { /* Workspace unavailable. */ }
        if (started.size > 256) started.delete(started.values().next().value);
      }
      // Initial CLI prompts can be admitted before the project plugin activates.
      const user = event.messages?.findLast(message => message.role === 'user');
      const text = typeof user?.content === 'string' ? user.content :
        Array.isArray(user?.content) ? user.content.filter(part => part.type === 'text').map(part => part.text).join(' ') : undefined;
      // Background results are synthetic user-role messages, never new user tasks.
      const synthetic = user?.metadata?.source === 'subagent' || text?.trimStart().startsWith('<background-result');
      if (synthetic && !children.has(event.sessionID)) return;
      if (!synthetic && typeof text === 'string' && (!seen.has(event.sessionID) || isNewTask(text))) await resume(event.sessionID, text);
      else if (resets.has(event.sessionID)) await applyReset(event.sessionID, resets.get(event.sessionID));
      if (resets.has(event.sessionID)) return;
      const intent = seen.get(event.sessionID);
      const guidance = (await run(['guidance', '--client', 'opencode', '--session', event.sessionID]))?.trim();
      if (resets.has(event.sessionID) || seen.get(event.sessionID) !== intent) return;
      if (guidance?.startsWith('Project memory, stored guidance.') && !event.system.some(item => item.text === guidance))
        event.system.push({ type: 'text', text: guidance });
      if (typeof text === 'string' && isResume(text)) {
        // Keep memory lookups in the helper during a resume request.
        if (event.tools && text.trim().split(/\s*\r?\n\s*/).every(line => /^(?:context resume|contextualize(?: (?:this|the|my|our) project)?)[.!]?$/i.test(line))) {
          delete event.tools.skill;
          for (const name of Object.keys(event.tools)) if (name.startsWith('contextengine_')) delete event.tools[name];
        }
        event.system.push({ type: 'text', text: 'Use the injected Context Machine brief for private task state. The Context Machine Memory subagent handles shared notes through MCP and all memory commands. Do not run memory scripts, load memory skills, inspect databases, or repeat its lookups in the main session. Continue project work from the brief when available.' });
      }
      if (!children.has(event.sessionID)) {
        const state = { session: event.sessionID, id: undefined, status: 'pending', paths: new Set(), idle: false };
        children.set(event.sessionID, state);
        if (children.size > 256) children.delete(children.keys().next().value);
        // Admit the helper before a short CLI turn can exit, with a bound on startup delay.
        const launch = (async () => {
          try {
            if (!started.has(event.sessionID)) {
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
              ? 'Resume the requested task. Call ContextEngine read_context for the repository project name when the MCP tool is available. Use engine read through the CLI only if MCP is unavailable. Use the local CLI for private task state. Return relevant shared notes and the task brief to the parent. Stop after the lookup if no context exists.'
              : 'Look up only the existing parent binding with bound. Start a new task only when the parent supplies a concise goal.';
            if (children.get(event.sessionID) !== state) {
              void ctx.session.interrupt({ sessionID: child.id }).catch(() => {});
              return;
            }
            await ctx.session.prompt({ sessionID: child.id, text:
              'Use the context-machine-memory skill. Pass --client opencode --session ' + event.sessionID + ' on memory commands. ' + instruction +
              ' Save a concise checkpoint when the parent supplies a goal or milestone. ' +
              'Return the task ID and revision, and any requested brief. Do not inspect unrelated files.' });
            if (children.get(event.sessionID) !== state) {
              void ctx.session.interrupt({ sessionID: child.id }).catch(() => {});
              return;
            }
            state.status = 'ready';
            if (state.idle) await flush(state);
          } catch { state.status = 'failed'; }
        })();
        let timer;
        await Promise.race([launch, new Promise(resolve => { timer = setTimeout(resolve, 250); })]);
        clearTimeout(timer);
      }
      const state = children.get(event.sessionID);
      const helper = state?.id;
      const helperRef = typeof helper === 'string' && /^[A-Za-z0-9_.:-]{1,200}$/.test(helper) ? helper : undefined;
      if (state?.status === 'pending' && state.notified !== 'pending') {
        state.notified = 'pending';
        event.system.push({ type: 'text', text: 'A Context Machine Memory helper is being prepared when permitted. Continue without waiting or launching another helper.' });
      } else if (helperRef && state.status === 'ready' && state.notified !== 'ready') {
        state.notified = 'ready';
        event.system.push({ type: 'text', text: 'Context Machine Memory has a background helper. Continue without waiting or running Context Machine Memory commands. Send the concise task goal, then decisions, verified checks and next actions at meaningful milestones using the subagent tool with sessionID ' + helperRef + '.' });
      } else if (state?.status === 'failed' && state.notified !== 'failed') {
        state.notified = 'failed';
        event.system.push({ type: 'text', text: 'The Context Machine Memory helper could not start. Continue the task. If the user explicitly requests a save, use the context-machine-memory skill manually.' });
      }
      const brief = pending.get(event.sessionID);
      if (brief) {
        pending.delete(event.sessionID);
        if (brief.startsWith('No saved Context Machine task') && bareResumes.has(event.sessionID)) emptyResumes.add(event.sessionID);
        event.system.push({ type: 'text', text: brief.startsWith('No saved Context Machine task')
          ? 'No private task was found. The background helper is checking shared project notes. Ask what to continue if it finds none.' : brief });
      }
      if (emptyResumes.has(event.sessionID) && event.tools) {
        for (const name of Object.keys(event.tools)) delete event.tools[name];
        if (emptyResumes.size > 256) emptyResumes.delete(emptyResumes.values().next().value);
      }
    });
    const flush = async state => {
      if (!redactText || children.get(state.session) !== state || state.status !== 'ready' || !state.id || !state.paths.size) return;
      const paths = [...state.paths].filter(p => redactText(p) === p);
      state.paths.clear();
      try {
        await ctx.session.prompt({ sessionID: state.id, delivery: 'queue', text:
          'Checkpoint observed progress for the parent session. Data: ' + JSON.stringify({ paths }) +
          '. Use the selected task ID and latest revision. Record only verified facts; do not assume other tests passed.' });
      } catch {
        for (const file of paths) state.paths.add(file);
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
      if (!await isRoot(event.sessionID) || resets.has(event.sessionID)) return;
      const eventId = typeof event.id === 'string' && /^[A-Za-z0-9_.:-]{1,200}$/.test(event.id) ? event.id : undefined;
      const command = event.tool === 'shell' && typeof event.input?.command === 'string' ? event.input.command : '';
      // Accept explicit Node test paths only. The CLI validates and fingerprints each target.
      const name = /[\r\n]/.test(command) ? undefined :
        /^[ \t]*(node --test(?: [\w./][\w./-]*){1,12}|node --test|npm test|npm run test|pnpm test|pnpm run test|yarn test|bun test)[ \t]*$/.exec(command)?.[1];
      const exit = event.result?.output?.exitCode;
      const workdir = event.input?.workdir;
      if (name && name.length <= 160 && redactText(name) === name && !name.split(' ').slice(2).some(target => target.split('/').some(part =>
        !part || part === '.' || part === '..' || /^(?:\.env(?:\..*)?|\.git|\.ssh|\.aws|\.gnupg|\.npmrc|\.pypirc|\.netrc|\.git-credentials|id_(?:rsa|dsa|ecdsa|ed25519)(?:\..*)?|(?:credentials|secrets?|tokens?)(?:\..*)?|.*\.(?:pem|key|p12|pfx))$/i.test(part))) &&
        Number.isSafeInteger(exit) && (workdir === undefined || typeof workdir === 'string' && resolve(directory, workdir) === directory)) {
        const result = exit === 0 ? 'passed' : 'failed';
        attachReceipt(event, await run(['observe-check', '--client', 'opencode', '--session', event.sessionID], { name, result, eventId }));
      }
      const patch = event.tool === 'patch' || event.tool === 'apply_patch';
      const files = patch && typeof event.input?.patchText === 'string' && event.input.patchText.length <= 262144
        ? [...event.input.patchText.matchAll(/^\*\*\* (?:Add File|Delete File|Update File|Move to): (.+)$/gm)].map(m => m[1])
        : ['write', 'edit'].includes(event.tool) ? [event.input?.path] : [];
      const safe = [...new Set(files)].filter(file => typeof file === 'string' && file.length <= 4096)
        .map(file => isAbsolute(file) ? relative(directory, file) : file.replace(/^(?:\.\/)+/, ''))
        .filter(file => !win32.isAbsolute(file) && !/^[a-z]:/i.test(file) && redactText(file) === file && file.length > 0 && file.length <= 300 && !file.split('/').some(part =>
          !part || part === '.' || part === '..' || /^(?:\.env(?:\..*)?|\.git|.*\.(?:pem|key|p12|pfx))$/i.test(part)) && !/[\\\x00-\x1f]/.test(file))
        .slice(0, 12);
      if (safe.length) {
        const command = ['*** Begin Patch', ...safe.map(file => '*** Update File: ' + file), '*** End Patch'].join('\n');
        const output = await hook('PostToolUse', payload('PostToolUse', event.sessionID, {
          tool_name: 'apply_patch', tool_input: { command }, tool_use_id: eventId,
        }));
        if (attachReceipt(event, output) && state) {
          state.idle = false;
          for (const file of safe) if (state.paths.size < 12) state.paths.add(file);
        }
      }
    });
  },
};
