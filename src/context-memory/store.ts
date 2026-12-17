import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { type Stats, chmodSync, lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { safeBranchName, safeRelativePath } from './workspace.js';
import { redactText } from './redact.js';
import { addProposals, decisionConflicts, resolveDecision, validateProposals, type Decision, type Proposal, type ReviewAction } from './decisions.js';

export type Scope = { repoId: string; repoName?: string; worktreeId: string; worktreeName?: string; branch: string };
export type Source = { client: string; sessionId: string };
export type Snapshot = {
  goal: string;
  constraints?: string[];
  done?: string[];
  decisions?: string[];
  avoid?: string[];
  checks?: { name: string; result: 'passed' | 'failed' | 'unknown' }[];
  blocker?: string | null;
  next?: string | null;
  paths?: string[];
};
export type Delta = Partial<Snapshot>;
export type Task = {
  id: string;
  scope: Scope;
  provisional?: true;
  lastScope?: Scope;
  revision: number;
  state: 'open' | 'blocked' | 'finished';
  snapshot: Snapshot;
  decisionHistory?: Decision[];
  checkEvidence?: { name: string; result: "passed" | "failed"; fingerprint: Record<string, string | null>; head?: string | null }[];
  source: Source;
  fingerprint: unknown;
  updatedAt: string;
};
export type CaptureReceipt = { id: string; revision: number };

const encode = (value: unknown) => JSON.stringify(value ?? null);
const hash = (value: unknown) => createHash('sha256').update(encode(value)).digest('hex');
const scopeKey = (scope: Scope) => encode([scope.repoId, scope.worktreeId, safeBranchName(scope.branch)]);
const safeScope = (scope: Scope): Scope => ({ ...scope, branch: safeBranchName(scope.branch),
  ...(scope.repoName && { repoName: redactText(scope.repoName) }),
  ...(scope.worktreeName && { worktreeName: redactText(scope.worktreeName) }) });
const assertSafePaths = (snapshot: Delta, fingerprint: unknown) => {
  const paths = [...(snapshot.paths ?? []), ...(fingerprint && typeof fingerprint === 'object' ? Object.keys(fingerprint) : [])];
  if (!paths.every(safeRelativePath)) throw new Error('Invalid relative path');
};

export function safeCheckPath(path: string): boolean {
  return safeRelativePath(path) && /^[\w./][\w./-]*$/.test(path);
}

export function checkTargets(name: string): string[] {
  if (typeof name !== 'string' || name.length > 160 || redactText(name) !== name) throw new Error('Invalid check');
  const match = /^(?:node --test|npm test|npm run test|pnpm test|pnpm run test|yarn test|bun test)(?: (.+))?$/.exec(name);
  const targets = match?.[1]?.split(' ') ?? [];
  if (!match || match[0] !== name || targets.length > 12 || !targets.every(safeCheckPath)) throw new Error('Invalid check');
  return [...new Set(targets)];
}

const receiptPrefix = 'observation:';
const unknownGoal = 'Goal not captured yet';
const provisionalNext = 'Inspect the changed files and ask the user what goal to save.';

function observationId(scope: Scope, source: Source, kind: string, target: string, nativeId?: string): string {
  if (!nativeId) return randomUUID();
  const digest = hash([scope.worktreeId, safeBranchName(scope.branch), source.client, source.sessionId, kind, target, nativeId]);
  // UUIDv8 keeps these hashed host identifiers compatible with UUID-only evidence handles.
  return digest.slice(0, 8) + '-' + digest.slice(8, 12) + '-8' + digest.slice(13, 16) +
    '-8' + digest.slice(17, 20) + '-' + digest.slice(20, 32);
}

type Row = { body: string };

export class ContextMemoryStore {
  private db: DatabaseSync;

  constructor(home: string) {
    mkdirSync(home, { recursive: true, mode: 0o700 });
    const dir = lstatSync(home);
    if (!dir.isDirectory() || dir.isSymbolicLink() || (process.getuid && dir.uid !== process.getuid()) || (dir.mode & 0o077) !== 0)
      throw new Error('Context Machine Memory home must be a private, owned directory');
    const file = join(realpathSync(home), 'memory.sqlite');
    let stat: Stats | undefined;
    try {
      stat = lstatSync(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    if (stat) {
      if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || (process.getuid && stat.uid !== process.getuid()) || (stat.mode & 0o077) !== 0)
        throw new Error('Context Machine Memory database must be a private, owned file');
    }
    const previousMask = process.umask(0o077);
    let db: DatabaseSync | undefined;
    try {
      this.db = db = new DatabaseSync(file);
      chmodSync(file, 0o600);
      this.db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=2000; PRAGMA journal_mode=WAL;');
      this.transaction(() => {
        const version = this.db.prepare('PRAGMA user_version').get() as { user_version: number };
        if (version.user_version > 7) throw new Error('Unsupported Context Machine Memory database version');
        if (version.user_version === 0) this.db.exec(`
          CREATE TABLE tasks (id TEXT PRIMARY KEY, scope TEXT NOT NULL, body TEXT NOT NULL);
          CREATE INDEX tasks_scope ON tasks(scope);
          CREATE TABLE bindings (scope TEXT NOT NULL, client TEXT NOT NULL, session TEXT NOT NULL,
            task TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, PRIMARY KEY(scope,client,session));
          CREATE TABLE revisions (task TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
            revision INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(task,revision));
          CREATE TABLE events (task TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
            event TEXT NOT NULL, digest TEXT NOT NULL, revision INTEGER NOT NULL, PRIMARY KEY(task,event));
          PRAGMA user_version=1;
        `);
        if (version.user_version < 2) this.db.exec(`
          CREATE TABLE recovery (task TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
            client TEXT NOT NULL, session TEXT NOT NULL, paths TEXT NOT NULL,
            PRIMARY KEY(task,client,session));
          PRAGMA user_version=2;
        `);
        if (version.user_version < 3) {
          this.db.exec(`CREATE TABLE observations (seq INTEGER PRIMARY KEY AUTOINCREMENT,
            id TEXT NOT NULL UNIQUE, task TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
            client TEXT NOT NULL, session TEXT NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL);
            CREATE INDEX observations_task ON observations(task); `);
          const old = this.db.prepare('SELECT task,client,session,paths FROM recovery').all() as
            { task: string; client: string; session: string; paths: string }[];
          const insert = this.db.prepare('INSERT INTO observations(id,task,client,session,kind,payload) VALUES(?,?,?,?,?,?)');
          for (const row of old) for (const path of JSON.parse(row.paths) as string[]) {
            if (safeRelativePath(path)) insert.run(randomUUID(), row.task, row.client, row.session, 'file_changed', encode({ path }));
          }
          this.db.exec('DELETE FROM recovery; PRAGMA user_version=3;');
        }
        if (version.user_version < 4) {
          this.db.exec(`
            ALTER TABLE tasks ADD COLUMN project TEXT;
            CREATE INDEX tasks_project ON tasks(project);
            CREATE TABLE project_rules (id TEXT PRIMARY KEY, project TEXT NOT NULL,
              task TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, topic TEXT NOT NULL, body TEXT NOT NULL);
            CREATE INDEX project_rules_project ON project_rules(project, topic);
            CREATE INDEX project_rules_task ON project_rules(task);
          `);
          const tasks = this.db.prepare('SELECT body FROM tasks').all() as Row[];
          const insert = this.db.prepare('INSERT INTO project_rules(id,project,task,topic,body) VALUES(?,?,?,?,?)');
          for (const row of tasks) {
            const task = JSON.parse(row.body) as Task;
            this.db.prepare('UPDATE tasks SET project=? WHERE id=?').run(task.scope.repoId, task.id);
            for (const decision of task.decisionHistory ?? []) {
              const rule = { ...decision, appliesTo: decision.appliesTo ?? { kind: 'task' as const }, origin: decision.origin ?? {
                worktreeId: task.scope.worktreeId, worktreeName: task.scope.worktreeName,
                branch: task.scope.branch, taskId: task.id,
              } };
              insert.run(rule.id, task.scope.repoId, task.id, rule.topic, encode(rule));
            }
          }
          this.db.exec('PRAGMA user_version=4;');
        }
        if (version.user_version < 5) {
          this.db.exec("ALTER TABLE bindings ADD COLUMN generation TEXT NOT NULL DEFAULT ''");
          const bindings = this.db.prepare('SELECT rowid FROM bindings').all() as { rowid: number }[];
          const update = this.db.prepare('UPDATE bindings SET generation=? WHERE rowid=?');
          for (const binding of bindings) update.run(randomUUID(), binding.rowid);
          this.db.exec('CREATE INDEX events_event ON events(event); PRAGMA user_version=5');
        }
        if (version.user_version < 6) this.db.exec(`
          CREATE TABLE IF NOT EXISTS capture_pauses (scope TEXT NOT NULL, client TEXT NOT NULL, session TEXT NOT NULL,
            PRIMARY KEY(scope,client,session));
          PRAGMA user_version=6;
        `);
        if (version.user_version < 7) this.db.exec(`
          CREATE TABLE IF NOT EXISTS binding_resets (scope TEXT NOT NULL, client TEXT NOT NULL, session TEXT NOT NULL,
            request TEXT NOT NULL, PRIMARY KEY(scope,client,session,request));
          PRAGMA user_version=7;
        `);
      });
    } catch (error) {
      db?.close();
      throw error;
    } finally {
      process.umask(previousMask);
    }
  }

  close() { this.db.close(); }

  private transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  // Adopt the old directory based identity when this checkout first opens the store.
  adoptRepo(previous: string, current: string, name: string): void {
    if (previous === current) return;
    if (!this.db.prepare('SELECT 1 FROM tasks WHERE project=? LIMIT 1').get(previous)) return;
    this.transaction(() => {
      const rows = this.db.prepare('SELECT id,body FROM tasks WHERE project=?').all(previous) as { id: string; body: string }[];
      const reidentify = (body: string) => {
        const task = JSON.parse(body) as Task;
        if (task.scope.repoId === previous) task.scope = { ...task.scope, repoId: current, repoName: name };
        if (task.lastScope?.repoId === previous) task.lastScope = { ...task.lastScope, repoId: current, repoName: name };
        return task;
      };
      for (const row of rows) {
        const task = reidentify(row.body);
        this.db.prepare('UPDATE tasks SET project=?,scope=?,body=? WHERE id=?')
          .run(current, scopeKey(task.scope), encode(task), row.id);
        const revisions = this.db.prepare('SELECT revision,body FROM revisions WHERE task=?').all(row.id) as { revision: number; body: string }[];
        for (const revision of revisions) this.db.prepare('UPDATE revisions SET body=? WHERE task=? AND revision=?')
          .run(encode(reidentify(revision.body)), row.id, revision.revision);
      }
      this.db.prepare('UPDATE project_rules SET project=? WHERE project=?').run(current, previous);
      const bindings = this.db.prepare('SELECT scope,client,session,task FROM bindings').all() as
        { scope: string; client: string; session: string; task: string }[];
      for (const binding of bindings) {
        const parts = JSON.parse(binding.scope) as string[];
        if (parts[0] !== previous) continue;
        const next = encode([current, ...parts.slice(1)]);
        this.db.prepare('INSERT OR IGNORE INTO bindings(scope,client,session,task,generation) VALUES(?,?,?,?,?)')
          .run(next, binding.client, binding.session, binding.task, randomUUID());
        this.db.prepare('DELETE FROM bindings WHERE scope=? AND client=? AND session=?')
          .run(binding.scope, binding.client, binding.session);
      }
      const pauses = this.db.prepare('SELECT scope,client,session FROM capture_pauses').all() as
        { scope: string; client: string; session: string }[];
      for (const pause of pauses) {
        const parts = JSON.parse(pause.scope) as string[];
        if (parts[0] !== previous) continue;
        this.db.prepare('INSERT OR IGNORE INTO capture_pauses(scope,client,session) VALUES(?,?,?)')
          .run(encode([current, ...parts.slice(1)]), pause.client, pause.session);
        this.db.prepare('DELETE FROM capture_pauses WHERE scope=? AND client=? AND session=?')
          .run(pause.scope, pause.client, pause.session);
      }
      const resets = this.db.prepare('SELECT scope,client,session,request FROM binding_resets').all() as
        { scope: string; client: string; session: string; request: string }[];
      for (const reset of resets) {
        const parts = JSON.parse(reset.scope) as string[];
        if (parts[0] !== previous) continue;
        this.db.prepare('INSERT OR IGNORE INTO binding_resets(scope,client,session,request) VALUES(?,?,?,?)')
          .run(encode([current, ...parts.slice(1)]), reset.client, reset.session, reset.request);
        this.db.prepare('DELETE FROM binding_resets WHERE scope=? AND client=? AND session=? AND request=?')
          .run(reset.scope, reset.client, reset.session, reset.request);
      }
    });
  }

  projectRules(scope: Scope): Decision[] {
    const rows = this.db.prepare('SELECT body FROM project_rules WHERE project=? ORDER BY rowid').all(scope.repoId) as Row[];
    return rows.map(row => {
      const rule = JSON.parse(row.body) as Decision;
      if (rule.origin?.worktreeId === scope.worktreeId && !rule.origin.worktreeName) rule.origin.worktreeName = scope.worktreeName;
      return rule;
    });
  }

  private hydrate(row: Row, scope: Scope): Task {
    const task = JSON.parse(row.body) as Task;
    if (!task.scope.repoName) task.scope.repoName = scope.repoName;
    if (task.scope.worktreeId === scope.worktreeId && !task.scope.worktreeName) task.scope.worktreeName = scope.worktreeName;
    const rules = this.db.prepare('SELECT body FROM project_rules WHERE task=? ORDER BY rowid').all(task.id) as Row[];
    if (rules.length) task.decisionHistory = rules.map(rule => JSON.parse(rule.body) as Decision);
    return task;
  }

  getTask(scope: Scope, id: string): Task | undefined {
    const row = this.db.prepare('SELECT body FROM tasks WHERE project=? AND id=?').get(scope.repoId, id) as Row | undefined;
    return row && this.hydrate(row, scope);
  }

  listTasks(scope: Scope): Task[] {
    const rows = this.db.prepare('SELECT body FROM tasks WHERE project=? ORDER BY rowid DESC').all(scope.repoId) as Row[];
    return rows.map(row => this.hydrate(row, scope));
  }

  getBinding(scope: Scope, source: Source): Task | undefined {
    return this.getBindingHandle(scope, source)?.task;
  }

  getBindingHandle(scope: Scope, source: Source): { task: Task; generation: string } | undefined {
    const row = this.db.prepare(`SELECT tasks.body, bindings.generation FROM bindings JOIN tasks ON tasks.id=bindings.task
      WHERE bindings.scope=? AND bindings.client=? AND bindings.session=?`).get(scopeKey(scope), source.client, source.sessionId) as (Row & { generation: string }) | undefined;
    return row && { task: this.hydrate(row, scope), generation: row.generation };
  }

  observations(scope: Scope, id: string): { id: string; seq: number; kind: string; payload: Record<string, string> }[] {
    if (!this.getTask(scope, id)) return [];
    const rows = this.db.prepare('SELECT id,seq,kind,payload FROM observations WHERE task=? ORDER BY seq LIMIT 256')
      .all(id) as { id: string; seq: number; kind: string; payload: string }[];
    return rows.map(row => ({ ...row, payload: JSON.parse(row.payload) as Record<string, string> }));
  }

  getRecovery(scope: Scope, id: string): string[] {
    return [...new Set(this.observations(scope, id).filter(o => o.kind === 'file_changed').map(o => o.payload.path))].slice(-12);
  }

  private reserveObservations(task: string, source: Source, count: number): boolean {
    const rows = this.db.prepare('SELECT count(*) AS n FROM observations WHERE task=?').get(task) as { n: number };
    if (rows.n + count <= 255) return true;
    // Reserve the last slot for a durable warning when capture overflows.
    const warning = this.db.prepare("SELECT 1 FROM observations WHERE task=? AND kind='capture_incomplete'").get(task);
    if (!warning && rows.n < 256) this.db.prepare('INSERT INTO observations(id,task,client,session,kind,payload) VALUES(?,?,?,?,?,?)')
      .run(randomUUID(), task, source.client, source.sessionId, 'capture_incomplete', '{}');
    return false;
  }

  private seenObservation(id: string): boolean {
    return !!this.db.prepare(`SELECT 1 FROM observations WHERE id=?
      UNION ALL SELECT 1 FROM events WHERE event=? LIMIT 1`).get(id, receiptPrefix + id);
  }

  recordRecovery(scope: Scope, source: Source, paths: string[], eventOrCreate: string | boolean = true): CaptureReceipt | undefined {
    scope = safeScope(scope);
    const safe = [...new Set(paths.filter(safeRelativePath))].slice(0, 12);
    if (!safe.length) return;
    return this.transaction(() => {
      if (this.db.prepare('SELECT 1 FROM capture_pauses WHERE scope=? AND client=? AND session=?')
        .get(scopeKey(scope), source.client, source.sessionId)) return;
      const eventId = typeof eventOrCreate === 'string' ? eventOrCreate : undefined;
      const edits = safe.map(path => ({ path, id: observationId(scope, source, 'file_changed', path, eventId) }))
        .filter(edit => !eventId || !this.seenObservation(edit.id));
      if (!edits.length) return;
      let task = this.getBinding(scope, source);
      if (!task || task.state === 'finished') {
        if (eventOrCreate === false) return;
        task = this.insertTask(scope, { goal: unknownGoal, next: provisionalNext }, source, null, true);
      }
      if (!this.reserveObservations(task.id, source, edits.length)) return;
      const insert = this.db.prepare('INSERT INTO observations(id,task,client,session,kind,payload) VALUES(?,?,?,?,?,?)');
      for (const { path, id } of edits) insert.run(id, task.id, source.client, source.sessionId, 'file_changed',
        encode({ path, repoId: scope.repoId, worktreeId: scope.worktreeId, branch: scope.branch }));
      return { id: task.id, revision: task.revision };
    });
  }

  recordCheck(scope: Scope, source: Source, name: string, result: 'passed' | 'failed', fingerprint: Record<string, string | null>, head: string | null, generation: string, nativeEventId?: string): boolean {
    return !!this.recordCheckReceipt(scope, source, name, result, fingerprint, head, generation, nativeEventId);
  }

  recordCheckReceipt(scope: Scope, source: Source, name: string, result: 'passed' | 'failed', fingerprint: Record<string, string | null>, head: string | null, generation: string, nativeEventId?: string): CaptureReceipt | undefined {
    const targets = checkTargets(name);
    if ((result !== 'passed' && result !== 'failed') || !fingerprint || typeof fingerprint !== 'object' ||
      Array.isArray(fingerprint) || Object.entries(fingerprint).some(([path, hash]) =>
        !safeCheckPath(path) || (hash !== null && (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)))) ||
      (head !== null && (typeof head !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head)))) throw new Error('Invalid check');
    const evidence: Record<string, string | null> = Object.assign(Object.create(null), fingerprint);
    for (const target of targets) if (!(target in evidence)) evidence[target] = null;
    if (Object.keys(evidence).length > 12) throw new Error('Invalid check');
    return this.transaction(() => {
      const binding = this.getBindingHandle(scope, source);
      if (!binding || binding.generation !== generation || binding.task.state === 'finished') return;
      const { task } = binding;
      const id = observationId(scope, source, 'check_result', name, nativeEventId);
      if (nativeEventId && this.seenObservation(id)) return;
      if (!this.reserveObservations(task.id, source, 1)) return;
      this.db.prepare('INSERT INTO observations(id,task,client,session,kind,payload) VALUES(?,?,?,?,?,?)')
        .run(id, task.id, source.client, source.sessionId, 'check_result',
          encode({ name, result, fingerprint: encode(evidence), head: head ?? "" }));
      return { id: task.id, revision: task.revision };
    });
  }

  bind(scope: Scope, id: string, source: Source): void {
    this.transaction(() => {
      const task = this.requireTask(scope, id);
      if (task.state === 'finished') throw new Error('Task is finished');
      this.bindTask(scope, id, source);
    });
  }

  resetBinding(scope: Scope, source: Source, request?: string): boolean {
    if (request !== undefined && !/^[a-f0-9]{64}$/.test(request)) throw new Error('Invalid reset handle');
    return this.transaction(() => {
      if (request) {
        const key = scopeKey(scope);
        const inserted = this.db.prepare('INSERT OR IGNORE INTO binding_resets(scope,client,session,request) VALUES(?,?,?,?)')
          .run(key, source.client, source.sessionId, request);
        if (!inserted.changes) return false;
        this.db.prepare(`DELETE FROM binding_resets WHERE rowid IN (SELECT rowid FROM binding_resets
          WHERE scope=? AND client=? AND session=? ORDER BY rowid DESC LIMIT -1 OFFSET 32)`)
          .run(key, source.client, source.sessionId);
      }
      this.db.prepare('DELETE FROM bindings WHERE scope=? AND client=? AND session=?').run(scopeKey(scope), source.client, source.sessionId);
      this.clearCapturePause(scope, source);
      return true;
    });
  }

  private clearCapturePause(scope: Scope, source: Source): void {
    this.db.prepare('DELETE FROM capture_pauses WHERE scope=? AND client=? AND session=?').run(scopeKey(scope), source.client, source.sessionId);
  }

  resume(scope: Scope, source: Source, id?: string): { task?: Task; choices?: Task[] } {
    return this.transaction(() => {
      const bound = this.getBinding(scope, source);
      let task = id ? this.getTask(scope, id) : bound;
      if (id && (!task || task.state === 'finished')) throw new Error('Task unavailable');
      if (!task || task.state === 'finished') {
        const choices = this.listTasks(scope).filter(t => t.state !== 'finished');
        if (choices.length > 1) {
          this.db.prepare('INSERT OR IGNORE INTO capture_pauses(scope,client,session) VALUES(?,?,?)')
            .run(scopeKey(scope), source.client, source.sessionId);
          return { choices };
        }
        task = choices[0];
      }
      if (task && task.id !== bound?.id) this.bindTask(scope, task.id, source);
      return { task };
    });
  }

  private bindTask(scope: Scope, id: string, source: Source) {
    this.clearCapturePause(scope, source);
    this.db.prepare(`INSERT INTO bindings(scope,client,session,task,generation) VALUES(?,?,?,?,?)
      ON CONFLICT(scope,client,session) DO UPDATE SET task=excluded.task,generation=excluded.generation
      WHERE bindings.task<>excluded.task`).run(scopeKey(scope), source.client, source.sessionId, id, randomUUID());
  }

  createTask(scope: Scope, snapshot: Snapshot, source: Source, fingerprint: unknown, newTask = false): Task {
    assertSafePaths(snapshot, fingerprint);
    scope = safeScope(scope);
    return this.transaction(() => {
      this.clearCapturePause(scope, source);
      const task = !newTask && this.getBinding(scope, source);
      if (task && !task.provisional && task.state !== 'finished') {
        if (task.snapshot.goal !== snapshot.goal) throw new Error('Task already bound. Use --new to start a separate task.');
        return task;
      }
      if (!task || !task.provisional || task.state === 'finished')
        return this.insertTask(scope, snapshot, source, fingerprint);
      if (snapshot.goal === unknownGoal) throw new Error('Real goal required to promote recovery');
      delete task.provisional;
      task.snapshot = { ...task.snapshot, ...snapshot };
      if (task.snapshot.next === provisionalNext) delete task.snapshot.next;
      task.state = task.snapshot.blocker ? 'blocked' : 'open';
      task.source = source;
      task.lastScope = scope;
      task.fingerprint = fingerprint ?? null;
      task.revision++;
      task.updatedAt = new Date().toISOString();
      this.saveRevision(task);
      return task;
    });
  }

  private insertTask(scope: Scope, snapshot: Snapshot, source: Source, fingerprint: unknown, provisional?: true): Task {
      const task: Task = { id: randomUUID(), scope, ...(provisional && { provisional }), revision: 1, state: snapshot.blocker ? 'blocked' : 'open', snapshot, source, fingerprint: fingerprint ?? null, updatedAt: new Date().toISOString() };
      this.db.prepare('INSERT INTO tasks(id,scope,project,body) VALUES(?,?,?,?)').run(task.id, scopeKey(scope), scope.repoId, encode(task));
      this.saveRevision(task);
      this.bindTask(scope, task.id, source);
      return task;
  }

  private requireTask(scope: Scope, id: string): Task {
    const task = this.getTask(scope, id);
    if (!task) throw new Error('Task not found');
    return task;
  }

  private saveRevision(task: Task) {
    this.db.prepare('UPDATE tasks SET body=? WHERE id=?').run(encode(task), task.id);
    this.db.prepare('INSERT INTO revisions(task,revision,body) VALUES(?,?,?)').run(task.id, task.revision, encode(task));
    this.db.prepare('DELETE FROM revisions WHERE task=? AND revision<=?').run(task.id, task.revision - 20);
  }

  checkpoint(scope: Scope, id: string, expectedRevision: number, eventId: string, delta: Delta, source: Source, fingerprint: unknown, proposals: Proposal[] = [], acknowledged: string[] = []): Task {
    assertSafePaths(delta, fingerprint);
    scope = safeScope(scope);
    return this.transaction(() => {
      const task = this.requireTask(scope, id);
      if (eventId.startsWith(receiptPrefix)) throw new Error('Invalid checkpoint handle');
      const digest = hash({ delta, source, ...(proposals.length ? { proposals } : {}), ...(acknowledged.length ? { acknowledged } : {}) });
      const event = this.db.prepare('SELECT digest,revision FROM events WHERE task=? AND event=?').get(id, eventId) as { digest: string; revision: number } | undefined;
      if (event) {
        if (event.digest !== digest && (proposals.length > 0 || acknowledged.length > 0 || event.digest !== hash({ delta, source, fingerprint }))) throw new Error('Event ID conflict');
        const receipt = this.db.prepare('SELECT body FROM revisions WHERE task=? AND revision=?').get(id, event.revision) as Row | undefined;
        if (!receipt) throw new Error('Receipt expired');
        return JSON.parse(receipt.body) as Task;
      }
      if (task.state === 'finished') throw new Error('Task is finished');
      if (task.revision !== expectedRevision) throw new Error('Revision conflict');
      const snapshot = { ...task.snapshot, ...delta };
      if (task.provisional && (!delta.goal || delta.goal === unknownGoal)) snapshot.next = provisionalNext;
      if (task.provisional && delta.goal && delta.goal !== unknownGoal) {
        if (this.getBinding(scope, source)?.id !== id) throw new Error('Task binding required to promote recovery');
        delete task.provisional;
        if (snapshot.next === provisionalNext) delete snapshot.next;
      }
      const changed = acknowledged.length > 0 || proposals.length > 0 || hash({ snapshot, fingerprint: fingerprint ?? null }) !== hash({ snapshot: task.snapshot, fingerprint: task.fingerprint });
      if (changed) {
        if (proposals.length) {
          const previous = task.decisionHistory ?? [];
          const origin = { worktreeId: scope.worktreeId, worktreeName: scope.worktreeName, branch: scope.branch, taskId: id };
          task.decisionHistory = addProposals(previous, validateProposals(proposals), source, randomUUID,
            this.observations(scope, id), origin, this.projectRules(scope));
          const insert = this.db.prepare('INSERT INTO project_rules(id,project,task,topic,body) VALUES(?,?,?,?,?)');
          for (const rule of task.decisionHistory.slice(previous.length)) insert.run(rule.id, scope.repoId, id, rule.topic, encode(rule));
        }
        task.snapshot = snapshot;
        task.source = source;
        task.lastScope = scope;
        task.fingerprint = fingerprint ?? null;
        task.state = snapshot.blocker ? 'blocked' : 'open';
        task.revision++;
        task.updatedAt = new Date().toISOString();
        this.saveRevision(task);
      }
      for (const observation of acknowledged) {
        const row = this.db.prepare('SELECT kind,payload FROM observations WHERE task=? AND id=?').get(id, observation) as { kind: string; payload: string } | undefined;
        if (!row) throw new Error('Observation unavailable');
        if (row.kind === 'check_result') {
          const data = JSON.parse(row.payload) as { name: string; result: 'passed' | 'failed'; fingerprint: string; head: string };
          task.checkEvidence = [...(task.checkEvidence ?? []).filter(c => c.name !== data.name),
            { name: data.name, result: data.result, fingerprint: JSON.parse(data.fingerprint), head: data.head || null }].slice(-20);
          this.db.prepare('UPDATE tasks SET body=? WHERE id=?').run(encode(task), id);
          this.db.prepare('UPDATE revisions SET body=? WHERE task=? AND revision=?').run(encode(task), id, task.revision);
        }
        // Only UUIDv8 observations have a stable host event identity to remember.
        if (observation[14] === '8') this.db.prepare('INSERT INTO events(task,event,digest,revision) VALUES(?,?,?,?)')
          .run(id, receiptPrefix + observation, '', task.revision);
        this.db.prepare('DELETE FROM observations WHERE task=? AND id=?').run(id, observation);
      }
      this.db.prepare('INSERT INTO events(task,event,digest,revision) VALUES(?,?,?,?)').run(id, eventId, digest, task.revision);
      return task;
    });
  }

  reviewDecision(scope: Scope, id: string, revision: number, decisionId: string, action: ReviewAction, expectedConflicts: string[] = []): Task {
    return this.transaction(() => {
      const task = this.requireTask(scope, id);
      if (task.revision !== revision) throw new Error('Revision conflict');
      if (!['accept', 'reject', 'override', 'keep-both'].includes(action)) throw new Error('Invalid review');
      const previous = task.decisionHistory?.find(d => d.id === decisionId);
      if (!previous) throw new Error('Proposal unavailable');
      const rules = this.projectRules(scope);
      const conflicts = decisionConflicts(previous, rules).map(d => d.id).sort();
      if ((action === 'override' || action === 'keep-both') &&
          encode(conflicts) !== encode([...expectedConflicts].sort())) throw new Error('Conflict changed');
      const resolved = resolveDecision(rules, decisionId, action);
      const update = this.db.prepare('UPDATE project_rules SET body=? WHERE id=? AND project=?');
      const affected = new Set<string>([id]);
      for (let i = 0; i < rules.length; i++) {
        if (encode(rules[i]) === encode(resolved[i])) continue;
        update.run(encode(resolved[i]), resolved[i].id, scope.repoId);
        if (resolved[i].origin) affected.add(resolved[i].origin!.taskId);
      }
      for (const taskId of affected) {
        const updated = this.requireTask(scope, taskId);
        if (action === 'override' || action === 'keep-both' || (action === 'accept' && previous.replaces)) updated.snapshot.next = null;
        updated.revision++;
        updated.updatedAt = new Date().toISOString();
        this.saveRevision(updated);
      }
      return this.requireTask(scope, id);
    });
  }

  finish(scope: Scope, id: string): Task {
    return this.transaction(() => {
      const task = this.requireTask(scope, id);
      if (task.state !== 'finished') {
        task.state = 'finished';
        task.revision++;
        task.updatedAt = new Date().toISOString();
        this.saveRevision(task);
      }
      return task;
    });
  }

  forget(scope: Scope, id: string): void {
    this.transaction(() => {
      this.requireTask(scope, id);
      this.db.prepare('DELETE FROM tasks WHERE id=?').run(id);
    });
  }
}
