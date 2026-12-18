import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test } from 'vitest';

test('root hooks commit before return, independently of helper delivery', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'context-memory-opencode-plugin-'));
  try {
    const cli = path.join(root, 'cli.cjs');
    const log = path.join(root, 'calls');
    fs.writeFileSync(cli, `
      const fs = require('node:fs');
      let input = '';
      process.stdin.on('data', chunk => input += chunk);
      process.stdin.on('end', () => {
        if (!input) {
          if (process.argv[2] === 'guidance' && process.argv.at(-1) === 'retry') {
            console.log('Project memory, stored guidance. ' + (fs.existsSync('reset-ok') ? 'current' : 'stale'));
          } else console.log('[]');
          return;
        }
        const payload = JSON.parse(input);
        fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(payload) + '\\n');
        if (payload.hook_event_name === 'SessionStart') { console.log(JSON.stringify({enrolled:true})); return; }
        if (payload.prompt === 'New task') {
          if (payload.session_id === 'retry') {
            if (!fs.existsSync('retry-ready')) { setInterval(() => {}, 10000); return; }
            if (!fs.existsSync('retry-success')) return;
            fs.writeFileSync('reset-ok', '');
          }
          console.log(JSON.stringify({reset:true}));
          return;
        }
        if (payload.tool_use_id === 'slow') { setInterval(() => {}, 10000); return; }
        if (process.argv.at(-1) === 'PostToolUse') console.log(JSON.stringify({recorded:true,id:'task_1',revision:2}));
        if (process.argv.at(-1) === 'UserPromptSubmit') console.log(JSON.stringify({hookSpecificOutput:{additionalContext:payload.session_id === 'empty' ? 'No saved Context Machine task was found' : 'stored brief'}}));
      });`);
    const redactor = 'export const redactText = text => text;';
    fs.writeFileSync(path.join(root, 'redact.js'), redactor);
    const redactorSha256 = createHash('sha256').update(redactor).digest('hex');
    const template = fs.readFileSync(path.resolve('integrations/opencode/context-memory.js'), 'utf8')
      .replace("'__CONTEXT_MEMORY_NODE__'", JSON.stringify(process.execPath))
      .replace("'__CONTEXT_MEMORY_CLI__'", JSON.stringify(cli))
      .replace('__CONTEXT_MEMORY_REDACTOR_SHA256__', redactorSha256);
    const plugin = path.join(root, 'plugin.mjs');
    fs.writeFileSync(plugin, template);
    const { default: memoryPlugin } = await import(pathToFileURL(plugin).href);
    const hooks: Record<string, (event: any) => any> = {};
    const calls: any[] = [];
    let childCount = 0;
    let holdNext = false;
    let release: (() => void) | undefined;
    await memoryPlugin.setup({
      location: { directory: root },
      session: {
        hook: async (name: string, fn: (event: any) => any) => { hooks[name] = fn; },
        get: async ({ sessionID }: any) => {
          if (sessionID === 'slow-lookup') await new Promise<void>(() => {});
          return { id: sessionID, parentID: sessionID === 'child' ? 'ses_123' : undefined };
        },
        interrupt: async (input: any) => { calls.push(['interrupt', input]); },
        create: async (input: any) => { calls.push(['create', input]); return { id: 'ses_child_' + ++childCount }; },
        prompt: async (input: any) => {
          calls.push(['prompt', input]);
          if (holdNext) { holdNext = false; await new Promise<void>(resolve => { release = resolve; }); }
        },
      },
      permission: { assert: async (input: any) => { calls.push(['permission', input]); if (input.sessionID === 'denied') throw new Error('Denied'); } },
      tool: { hook: async (name: string, fn: (event: any) => any) => { hooks[name] = fn; } },
    });
    const waitFor = async (check: () => boolean) => {
      for (let i = 0; i < 100 && !check(); i++) await new Promise(r => setTimeout(r, 20));
      expect(check()).toBe(true);
    };
    await hooks.prompt({ sessionID: 'ses_123', prompt: { text: 'Continue the previous task. Check tests.' } });
    const event = { sessionID: 'ses_123', agent: 'build', model: { id: 'free', providerID: 'opencode' }, system: [] as { text: string }[], messages: [{ role: 'user', content: 'Continue the previous task. Check tests.' }] };
    await hooks.context(event);
    const next = { ...event, system: [] as { text: string }[] };
    await hooks.context(next);
    expect(next.system.some(x => x.text === 'stored brief')).toBe(false);
    await hooks.context({ ...event, messages: [{ role: 'user', content: '<background-result kind=\"subagent\">Done</background-result>', metadata: { source: 'subagent' } }] });
    expect(event.system.some(x => x.text === 'stored brief')).toBe(true);
    await waitFor(() => calls.some(x => x[0] === 'prompt'));
    expect(calls.filter(x => x[0] === 'create')).toHaveLength(1);
    expect(calls[1][1].model).toEqual(event.model);
    expect(calls[0][0]).toBe('permission');
    await hooks['execute.after']({ status: 'error', tool: 'write', input: { path: 'bad' }, sessionID: 'ses_123' });
    await hooks['execute.after']({ status: 'completed', tool: 'patch', sessionID: 'ses_123',
      input: { patchText: '*** Begin Patch\n*** Update File: ././src/a.ts\n*** Update File: ./../escape.ts\n*** Update File: ./.env.local\n*** Add File: src/b.ts\n+secret content\n*** Update File: C:/Users/name/private.ts\n*** End Patch' } });
    for (const command of ['npm test\necho done', 'pnpm test\recho done', 'yarn test\r\n', 'npm test --prefix /another/project', 'npm test --help', 'node --test ../sibling/private.ts', 'node --test /tmp/private.ts']) {
      await hooks['execute.after']({ status: 'completed', tool: 'shell', sessionID: 'ses_123', input: { command }, result: { output: { exitCode: 0 } } });
    }
    await hooks['execute.after']({ status: 'completed', tool: 'shell', sessionID: 'ses_123', input: { command: 'node --test' }, result: { output: { exitCode: 7 } } });
    await hooks['execute.after']({ status: 'completed', tool: 'shell', sessionID: 'ses_123', input: { command: 'node --test src/retry.test.js' }, result: { output: { exitCode: 0 } } });
    for (const command of ['node --test src/../private.js', 'node --test /tmp/private.js', 'node --test --watch', 'node --test src/test.js && echo ok', 'node --test .env', 'node --test .ssh/id_rsa']) {
      await hooks['execute.after']({ status: 'completed', tool: 'shell', sessionID: 'ses_123', input: { command }, result: { output: { exitCode: 0 } } });
    }
    await hooks['execute.after']({ status: 'completed', tool: 'shell', sessionID: 'ses_123', input: { command: 'node --test && echo secret' }, result: { output: { exitCode: 0 } } });
    hooks['experimental.idle']({ sessionID: 'ses_123' });
    await waitFor(() => calls.filter(x => x[0] === 'prompt').length === 2);
    await waitFor(() => {
      if (!fs.existsSync(log)) return false;
      const recorded = fs.readFileSync(log, 'utf8');
      return recorded.includes('node --test') && recorded.includes('"hook_event_name":"PostToolUse"');
    });
    const logCalls = fs.readFileSync(log, 'utf8').trim().split('\n').map(s => JSON.parse(s));
    expect(logCalls.filter(c => c.hook_event_name).map(c => c.hook_event_name)).toEqual(['UserPromptSubmit', 'SessionStart', 'PostToolUse']);
    expect(logCalls.filter(c => c.name)).toEqual([{ name: 'node --test', result: 'failed' }, { name: 'node --test src/retry.test.js', result: 'passed' }]);
    expect(logCalls.find(c => c.hook_event_name === 'PostToolUse').tool_input.command).toContain('*** Update File: src/a.ts');
    expect(logCalls.find(c => c.hook_event_name === 'PostToolUse').tool_input.command).toContain('*** Update File: src/b.ts');
    expect(logCalls.find(c => c.hook_event_name === 'PostToolUse').tool_input.command).not.toContain('C:/Users/name/private.ts');
    expect(logCalls.find(c => c.hook_event_name === 'PostToolUse').tool_input.command).not.toMatch(/escape\.ts|\.env\.local/);
    expect(JSON.stringify(calls)).not.toContain('secret content');
    expect(calls.at(-1)[1].text).toContain('src/a.ts');
    expect(calls.at(-1)[1].text).not.toContain('C:/Users/name/private.ts');
    expect(calls.at(-1)[1].text).not.toContain('node --test');
    expect(calls.at(-1)[1].text).not.toContain('/outside/private.ts');
    expect(calls.at(-1)[1].text).not.toContain('.env.local');
    expect(calls.find(x => x[0] === 'prompt')[1].text).toContain('Resume the requested task');
    await hooks.prompt({ sessionID: 'child', prompt: { text: 'Continue' } });
    await hooks.context({ sessionID: 'child', agent: 'general', system: [] });
    await hooks.prompt({ sessionID: 'ses_123', prompt: { text: 'Also add a test' } });
    await hooks.context({ sessionID: 'ses_123', agent: 'build', system: [], messages: [{ role: 'user', content: 'Also add a test' }] });
    expect(calls.filter(x => x[0] === 'create')).toHaveLength(1);
    await hooks.prompt({ sessionID: 'ses_123', prompt: { text: 'New task: add a parser' } });
    const after = { sessionID: 'ses_123', agent: 'build', system: [] as { text: string }[], messages: [{ role: 'user', content: 'New task: add a parser' }] };
    await hooks.context(after);
    expect(after.system.some(x => x.text === 'stored brief')).toBe(false);
    await waitFor(() => calls.filter(x => x[0] === 'prompt').length === 3);
    expect(calls.filter(x => x[0] === 'create')).toHaveLength(2);
    expect(calls.at(-1)[1].text).toContain('Start a new task only when the parent supplies a concise goal');
    await hooks.context({ sessionID: 'denied', agent: 'build', system: [], messages: [{ role: 'user', content: 'New task' }] });
    await waitFor(() => calls.some(x => x[0] === 'permission' && x[1].sessionID === 'denied'));
    expect(calls.filter(x => x[0] === 'create')).toHaveLength(2);
    const deniedWrite = { id: 'call-write', sessionID: 'denied', status: 'completed', tool: 'write', input: { path: 'src/denied.ts' }, result: { metadata: { original: true } } };
    await hooks['execute.after'](deniedWrite);
    expect(fs.readFileSync(log, 'utf8')).toContain('src/denied.ts');
    expect(JSON.parse(fs.readFileSync(log, 'utf8').trim().split('\n').at(-1)!)).toMatchObject({ tool_use_id: 'call-write' });
    expect(deniedWrite.result.metadata).toEqual({ original: true, contextMachineMemory: { id: 'task_1', revision: 2 } });
    const fallback = { sessionID: 'denied', agent: 'build', system: [], messages: [{ role: 'user', content: 'New task: PRIVATE-GOAL' }] };
    await hooks.context(fallback);
    await hooks.context(fallback);
    const resets = fs.readFileSync(log, 'utf8').trim().split('\n').map(s => JSON.parse(s)).filter(call => call.session_id === 'denied' && call.prompt === 'New task');
    expect(resets).toHaveLength(2);
    expect(resets[0].event_id).not.toBe(resets[1].event_id);
    expect(fs.readFileSync(log, 'utf8')).not.toContain('PRIVATE-GOAL');
    holdNext = true;
    await hooks.prompt({ sessionID: 'ses_123', prompt: { text: 'New task: third' } });
    await hooks.context({ sessionID: 'ses_123', agent: 'build', system: [], messages: [{ role: 'user', content: 'New task: third' }] });
    await waitFor(() => !!release);
    const whilePending = { ...deniedWrite, id: 'call-edit', sessionID: 'ses_123', tool: 'edit', result: { metadata: {} } };
    await hooks['execute.after'](whilePending);
    expect(whilePending.result.metadata).toHaveProperty('contextMachineMemory');
    const slow = { ...whilePending, id: 'slow', result: { metadata: {} } };
    await hooks['execute.after'](slow);
    expect(slow.result.metadata).toEqual({});
    const childWrite = { ...whilePending, sessionID: 'child', input: { path: 'src/child.ts' }, result: { metadata: {} } };
    await hooks['execute.after'](childWrite);
    expect(childWrite.result.metadata).toEqual({});
    await hooks['execute.after']({ ...childWrite, sessionID: 'slow-lookup' });
    expect(fs.readFileSync(log, 'utf8')).not.toContain('src/child.ts');
    await hooks.prompt({ sessionID: 'ses_123', prompt: { text: 'New task: fourth' } });
    await hooks.context({ sessionID: 'ses_123', agent: 'build', system: [], messages: [{ role: 'user', content: 'New task: fourth' }] });
    await waitFor(() => calls.some(x => x[0] === 'interrupt' && x[1].sessionID === 'ses_child_3'));
    release?.();
    await waitFor(() => calls.filter(x => x[0] === 'interrupt' && x[1].sessionID === 'ses_child_3').length === 2);
    const retryContext = { sessionID: 'retry', agent: 'build', system: [] as { text: string }[], messages: [{ role: 'user', content: 'New task: switch' }] };
    await hooks.prompt({ sessionID: 'retry', messageID: 'new-prompt-id', prompt: { text: 'New task: switch' } });
    const gated = { ...whilePending, id: 'gated-edit', sessionID: 'retry', result: { metadata: {} } };
    await hooks['execute.after'](gated);
    expect(gated.result.metadata).toEqual({});
    fs.writeFileSync(path.join(root, 'retry-ready'), '');
    await hooks.context(retryContext);
    expect(retryContext.system).toEqual([]);
    await hooks['execute.after']({ ...gated, id: 'gated-check', tool: 'shell', input: { command: 'npm test' }, result: { output: { exitCode: 0 } } });
    expect(fs.readFileSync(log, 'utf8')).not.toMatch(/gated-edit|gated-check/);
    fs.writeFileSync(path.join(root, 'retry-success'), '');
    await hooks.context(retryContext);
    expect(retryContext.system.map(item => item.text)).toContain('Project memory, stored guidance. current');
    const retries = fs.readFileSync(log, 'utf8').trim().split('\n').map(s => JSON.parse(s)).filter(call => call.session_id === 'retry' && call.prompt === 'New task');
    expect(retries.map(call => call.event_id)).toEqual(['new-prompt-id', 'new-prompt-id', 'new-prompt-id']);
    await hooks['execute.after'](gated);
    expect(gated.result.metadata).toHaveProperty('contextMachineMemory');
    await hooks.prompt({ sessionID: 'alias', prompt: { text: 'context resume\ncontext resume' } });
    const alias = { sessionID: 'alias', agent: 'build', system: [] as { text: string }[], tools: { skill: {}, contextengine_read_context: {}, shell: {} },
      messages: [{ role: 'user', content: [{ type: 'text', text: 'context resume\ncontext resume' }] }] };
    await hooks.context(alias);
    expect(alias.system.some(item => item.text.includes('Do not run memory scripts'))).toBe(true);
    expect(alias.system.some(item => item.text === 'stored brief')).toBe(true);
    expect(Object.keys(alias.tools)).toEqual(['shell']);
    await hooks.prompt({ sessionID: 'empty', prompt: { text: 'context resume' } });
    const empty = { ...alias, sessionID: 'empty', system: [] as { text: string }[], tools: { skill: {}, shell: {}, read: {} } };
    await hooks.context(empty);
    expect(Object.keys(empty.tools)).toEqual([]);
    expect(empty.system.some(item => item.text.includes('No private task'))).toBe(true);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
}, 12000);
