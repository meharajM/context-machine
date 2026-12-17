import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'context-machine-global-'));
const home = path.join(tmp, 'home');
const project = path.join(tmp, 'project');
const other = path.join(tmp, 'other');
fs.mkdirSync(home, { mode: 0o700 });
for (const dir of [project, other]) fs.mkdirSync(dir);
const cli = path.resolve('packages/context-machine-cli/dist/build/context-memory/cli.js');
const env = { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, '.config'),
  CODEX_HOME: path.join(home, '.codex'), CONTEXT_MEMORY_HOME: path.join(home, 'memory'),
  CONTEXT_ENGINE_ROOT: path.join(home, 'engine'), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(home, '.gitconfig') };
const run = (cmd, args, cwd = project, input) => execFileSync(cmd, args, { cwd, env, input: input && JSON.stringify(input), encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
const cm = (args, cwd, input) => run(process.execPath, [cli, ...args], cwd, input);
try {
  const external = path.join(tmp, 'existing-skill');
  const linked = path.join(home, '.config/opencode/skills/team-project-memory');
  fs.mkdirSync(external);
  fs.writeFileSync(path.join(external, 'SKILL.md'), 'Existing skill');
  fs.mkdirSync(path.dirname(linked), { recursive: true });
  fs.symlinkSync(external, linked, 'dir');
  for (const dir of [project, other]) {
    run('git', ['init', '-q'], dir);
    run('git', ['remote', 'add', 'origin', 'https://example.com/org/project.git'], dir);
  }
  for (const client of ['codex', 'claude', 'opencode', 'copilot']) {
    cm(['setup', '--client', client]);
    const doctor = JSON.parse(cm(['doctor', '--client', client]));
    assert.equal(doctor.memory.ok, true, JSON.stringify(doctor));
    assert.equal(doctor.bundled.ok, true, JSON.stringify(doctor));
    if (client === 'copilot') assert.equal(doctor.vscode.ok, true, JSON.stringify(doctor));
  }
  assert.deepEqual(fs.readdirSync(project), ['.git']);
  const hook = { hook_event_name: 'UserPromptSubmit', session_id: 'new', cwd: other, prompt: 'contextualize' };
  const empty = JSON.parse(cm(['hook', 'codex', 'UserPromptSubmit', '--global'], other, hook));
  assert.match(empty.hookSpecificOutput.additionalContext, /ask the user/i);
  const task = JSON.parse(cm(['start', '--client', 'codex', '--session', 'old'], project, { goal: 'Finish retries' }));
  const resumed = JSON.parse(cm(['hook', 'codex', 'UserPromptSubmit', '--global'], other, hook));
  assert.match(resumed.hookSpecificOutput.additionalContext, /Finish retries/);
  for (const client of ['claude', 'opencode']) {
    const result = JSON.parse(cm(['hook', client, 'UserPromptSubmit', '--global'], other, hook));
    assert.match(result.hookSpecificOutput.additionalContext, /Finish retries/);
  }
  const copilot = JSON.parse(cm(['hook', 'copilot', 'sessionStart', '--global'], other, {
    sessionId: 'copilot-new', cwd: other, initialPrompt: 'contextualize'
  }));
  assert.match(copilot.additionalContext, /Finish retries/);
  assert.match(cm(['resume', task.id], other), /Finish retries/);
  cm(['engine', 'init', 'project']);
  cm(['engine', 'append', 'project', 'Notes'], project, { text: 'Verified retry behavior' });
  assert.match(cm(['engine', 'search', 'project', 'retry']), /Verified retry behavior/);
  const notes = cm(['engine', 'read', 'project']);
  assert.match(notes, /Verified retry behavior/);
  cm(['engine', 'log', 'project', 'Notes'], project, { sessionId: 'smoke', outcome: 'Checks passed' });
  const proposal = cm(['engine', 'propose', 'project'], project, { sessionId: 'smoke', content: notes + '\n## Extra\nA note\n' });
  const patch = /patch-\d+-[a-z0-9]{6}/.exec(proposal)?.[0];
  assert.ok(patch);
  assert.match(cm(['engine', 'list', 'project']), new RegExp(patch));
  assert.throws(() => cm(['engine', 'apply', 'project', patch]));
  cm(['engine', 'apply', 'project', patch, '--confirm']);
  cm(['engine', 'undo', 'project', '--confirm']);
  cm(['engine', 'compact', 'project', 'Notes', '--confirm'], project, { summary: 'Retry checks passed' });
  for (const client of ['codex', 'claude', 'opencode', 'copilot']) cm(['uninstall', '--client', client]);
  assert.equal(fs.readFileSync(path.join(linked, 'SKILL.md'), 'utf8'), 'Existing skill');
  assert.deepEqual(fs.readdirSync(project), ['.git']);
  console.log('Global setup, project handoff, CLI fallback and uninstall passed for all clients');
} finally { fs.rmSync(tmp, { recursive: true, force: true }); }
