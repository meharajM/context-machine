import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { type Stats, chmodSync, lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { safeRelativePath } from './workspace.js';
import { redactText } from './redact.js';
import { addProposals, resolveDecision, validateProposals, type Decision, type Proposal } from './decisions.js';

export type Scope = { repoId: string; worktreeId: string; branch: string };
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
  revision: number;
  state: 'open' | 'blocked' | 'finished';
  snapshot: Snapshot;
  decisionHistory?: Decision[];
  checkEvidence?: { name: string; result: "passed" | "failed"; fingerprint: Record<string, string | null>; head?: string | null }[];
  source: Source;
  fingerprint: unknown;
  updatedAt: string;
};

const encode = (value: unknown) => JSON.stringify(value ?? null);
const hash = (value: unknown) => createHash('sha256').update(encode(value)).digest('hex');
const scopeKey = (scope: Scope) => encode([scope.repoId, scope.worktreeId, scope.branch]);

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
        if (version.user_version > 3) throw new Error('Unsupported Context Machine Memory database version');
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

  getTask(scope: Scope, id: string): Task | undefined {
    const row = this.db.prepare('SELECT body FROM tasks WHERE scope=? AND id=?').get(scopeKey(scope), id) as Row | undefined;
    return row && JSON.parse(row.body) as Task;
  }

  listTasks(scope: Scope): Task[] {
    const rows = this.db.prepare('SELECT body FROM tasks WHERE scope=? ORDER BY rowid DESC').all(scopeKey(scope)) as Row[];
    return rows.map(row => JSON.parse(row.body) as Task);
  }

  getBinding(scope: Scope, source: Source): Task | undefined {
    const row = this.db.prepare(`SELECT tasks.body FROM bindings JOIN tasks ON tasks.id=bindings.task
      WHERE bindings.scope=? AND bindings.client=? AND bindings.session=?`).get(scopeKey(scope), source.client, source.sessionId) as Row | undefined;
    return row && JSON.parse(row.body) as Task;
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

  recordRecovery(scope: Scope, source: Source, paths: string[], createForEdit = false): void {
    const safe = paths.filter(safeRelativePath).slice(0, 12);
    if (!safe.length) return;
    this.transaction(() => {
      let task = this.getBinding(scope, source);
      if (createForEdit && (!task || task.state === 'finished')) {
        task = this.insertTask(scope, { goal: 'Continue changes in ' + safe[0],
          next: 'Review the recorded changes and run relevant checks.', paths: safe }, source, null);
      }
      if (!task || task.state === 'finished') return;
      const insert = this.db.prepare('INSERT INTO observations(id,task,client,session,kind,payload) VALUES(?,?,?,?,?,?)');
      const unique = [...new Set(safe)];
      if (!this.reserveObservations(task.id, source, unique.length)) return;
      for (const path of unique) insert.run(randomUUID(), task.id, source.client, source.sessionId, 'file_changed', encode({ path }));
    });
  }

  recordCheck(scope: Scope, source: Source, name: string, result: 'passed' | 'failed', fingerprint: Record<string, string | null>, head: string | null): void {
    if (!/^(?:node --test|npm test|npm run test|pnpm test|pnpm run test|yarn test|bun test)(?: [\w./-]+)*$/.test(name) ||
      name.length > 160 || redactText(name) !== name || (result !== 'passed' && result !== 'failed')) throw new Error('Invalid check');
    this.transaction(() => {
      const task = this.getBinding(scope, source);
      if (!task || task.state === 'finished') return;
      if (!this.reserveObservations(task.id, source, 1)) return;
      this.db.prepare('INSERT INTO observations(id,task,client,session,kind,payload) VALUES(?,?,?,?,?,?)')
        .run(randomUUID(), task.id, source.client, source.sessionId, 'check_result',
          encode({ name, result, fingerprint: encode(fingerprint), head: head ?? "" }));
    });
  }

  bind(scope: Scope, id: string, source: Source): void {
    this.transaction(() => {
      const task = this.requireTask(scope, id);
      if (task.state === 'finished') throw new Error('Task is finished');
      this.bindTask(scope, id, source);
    });
  }

  private bindTask(scope: Scope, id: string, source: Source) {
    this.db.prepare(`INSERT INTO bindings(scope,client,session,task) VALUES(?,?,?,?)
      ON CONFLICT(scope,client,session) DO UPDATE SET task=excluded.task`).run(scopeKey(scope), source.client, source.sessionId, id);
  }

  createTask(scope: Scope, snapshot: Snapshot, source: Source, fingerprint: unknown): Task {
    return this.transaction(() => this.insertTask(scope, snapshot, source, fingerprint));
  }

  private insertTask(scope: Scope, snapshot: Snapshot, source: Source, fingerprint: unknown): Task {
      const task: Task = { id: randomUUID(), scope, revision: 1, state: snapshot.blocker ? 'blocked' : 'open', snapshot, source, fingerprint: fingerprint ?? null, updatedAt: new Date().toISOString() };
      this.db.prepare('INSERT INTO tasks(id,scope,body) VALUES(?,?,?)').run(task.id, scopeKey(scope), encode(task));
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
    return this.transaction(() => {
      const task = this.requireTask(scope, id);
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
      const changed = acknowledged.length > 0 || proposals.length > 0 || hash({ snapshot, fingerprint: fingerprint ?? null }) !== hash({ snapshot: task.snapshot, fingerprint: task.fingerprint });
      if (changed) {
        if (proposals.length) task.decisionHistory = addProposals(task.decisionHistory ?? [], validateProposals(proposals), source, randomUUID, this.observations(scope, id));
        task.snapshot = snapshot;
        task.source = source;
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
        this.db.prepare('DELETE FROM observations WHERE task=? AND id=?').run(id, observation);
      }
      this.db.prepare('INSERT INTO events(task,event,digest,revision) VALUES(?,?,?,?)').run(id, eventId, digest, task.revision);
      return task;
    });
  }

  reviewDecision(scope: Scope, id: string, revision: number, decisionId: string, action: 'accept' | 'reject'): Task {
    return this.transaction(() => {
      const task = this.requireTask(scope, id);
      if (task.state === 'finished' || task.revision !== revision) throw new Error('Revision conflict');
      if (action !== 'accept' && action !== 'reject') throw new Error('Invalid review');
      const previous = task.decisionHistory?.find(d => d.id === decisionId);
      task.decisionHistory = resolveDecision(task.decisionHistory ?? [], decisionId, action);
      if (action === 'accept' && previous?.replaces) task.snapshot.next = null;
      task.revision++;
      task.updatedAt = new Date().toISOString();
      this.saveRevision(task);
      return task;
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
