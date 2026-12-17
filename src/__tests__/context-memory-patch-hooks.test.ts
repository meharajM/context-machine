import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseClaudeHook } from '../context-memory/adapters/claude.js';
import { parseCodexHook } from '../context-memory/adapters/codex.js';
import { handleHook } from '../context-memory/hooks.js';
import { enrollWorkspace } from '../context-memory/workspace.js';
import { ContextMemoryStore } from '../context-memory/store.js';
import { ContextMemoryService } from '../context-memory/service.js';

const patch = [
  '*** Begin Patch',
  '*** Add File: src/new.ts',
  '+secret content',
  '*** Update File: old.ts',
  '*** Move to: src/moved.ts',
  '@@',
  '-old',
  '+new',
  '*** Delete File: removed.ts',
  '*** End Patch',
].join('\n');
const envelope = (command: string) => ({
  hook_event_name: 'PostToolUse', session_id: 'bound', cwd: '/repo',
  tool_name: 'apply_patch', tool_input: { command },
});

describe('patch hook paths', () => {
  for (const parse of [parseCodexHook, parseClaudeHook]) {
    it('extracts bounded file headers without retaining patch contents', () => {
      expect(parse(envelope(patch))?.paths).toEqual(['src/new.ts', 'old.ts', 'src/moved.ts', 'removed.ts']);
      expect(parse(envelope('*** Begin Patch\n*** Add File: x\n+unfinished'))?.paths).toEqual([]);
      expect(parse(envelope('x'.repeat(262145)))?.paths).toEqual([]);
      const many = ['*** Begin Patch', ...Array.from({ length: 65 }, (_, i) => '*** Delete File: ' + i), '*** End Patch'].join('\n');
      expect(parse(envelope(many))?.paths).toEqual([]);
      expect(parse({ ...envelope(patch), tool_name: 'Bash' })?.paths).toBeUndefined();
    });
  }

  it('records only safe patch paths for a bound session', () => {
    const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'context-memory-patch-')));
    const repo = path.join(tmp, 'repo');
    const home = path.join(tmp, 'private');
    try {
      execFileSync('git', ['init', '-q', repo]);
      const ws = enrollWorkspace(repo, home);
      const scope = { repoId: ws.repoId, worktreeId: ws.worktreeId, branch: ws.branch };
      const store = new ContextMemoryStore(home);
      try {
        const task = new ContextMemoryService(store).start(scope, { goal: 'Test patch' }, { client: 'codex', sessionId: 'bound' }, {});
        const command = patch.replace('*** End Patch', '*** Add File: ../outside.ts\n+x\n*** Add File: .env\n+x\n*** End Patch');
        for (const tool_response of ['apply_patch verification failed', { metadata: { exit_code: 1 } }, { success: false }]) {
          handleHook('codex', 'PostToolUse', { ...envelope(command), cwd: repo, tool_response }, home);
        }
        expect(store.getRecovery(scope, task.id)).toEqual([]);
        handleHook('codex', 'PostToolUse', { ...envelope(command), cwd: repo }, home);
        expect(store.getRecovery(scope, task.id).sort()).toEqual(['old.ts', 'removed.ts', 'src/moved.ts', 'src/new.ts']);
      } finally { store.close(); }
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });
});
