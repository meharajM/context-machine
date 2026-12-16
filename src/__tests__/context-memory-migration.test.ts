import { DatabaseSync } from 'node:sqlite';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { migrateLegacyMemoryHome } from '../context-memory/migration.js';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

function fixture() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'legacy-memory-migrate-')));
  roots.push(root);
  const legacy = path.join(root, '.context-passport');
  const destination = path.join(root, '.context-machine-memory');
  fs.mkdirSync(legacy, { mode: 0o700 });
  return { root, legacy, destination };
}

function legacyDatabase(legacy: string) {
  const file = path.join(legacy, 'passport.sqlite');
  const db = new DatabaseSync(file);
  fs.chmodSync(file, 0o600);
  db.exec(`
    PRAGMA journal_mode=WAL;
    CREATE TABLE tasks (id TEXT PRIMARY KEY, scope TEXT NOT NULL, body TEXT NOT NULL);
    CREATE TABLE bindings (scope TEXT NOT NULL, client TEXT NOT NULL, session TEXT NOT NULL,
      task TEXT NOT NULL REFERENCES tasks(id), PRIMARY KEY(scope,client,session));
    CREATE TABLE revisions (task TEXT NOT NULL REFERENCES tasks(id), revision INTEGER NOT NULL,
      body TEXT NOT NULL, PRIMARY KEY(task,revision));
    CREATE TABLE events (task TEXT NOT NULL REFERENCES tasks(id), event TEXT NOT NULL,
      digest TEXT NOT NULL, revision INTEGER NOT NULL, PRIMARY KEY(task,event));
    CREATE TABLE recovery (task TEXT NOT NULL REFERENCES tasks(id), client TEXT NOT NULL,
      session TEXT NOT NULL, paths TEXT NOT NULL, PRIMARY KEY(task,client,session));
    PRAGMA user_version=2;
    INSERT INTO tasks VALUES ('task', 'scope', '{"goal":"committed"}');
  `);
  return db;
}

test('copies committed WAL data and enrollment into a private new home without modifying the source', async () => {
  const { legacy, destination } = fixture();
  const db = legacyDatabase(legacy);
  try {
    const enrollment = JSON.stringify(['a'.repeat(64)]);
    fs.writeFileSync(path.join(legacy, 'enrolled.json'), enrollment, { mode: 0o600 });
    expect(fs.existsSync(path.join(legacy, 'passport.sqlite-wal'))).toBe(true);
    db.exec("BEGIN IMMEDIATE; INSERT INTO tasks VALUES ('uncommitted', 'scope', '{}')");
    expect(await migrateLegacyMemoryHome(legacy, destination)).toEqual({ status: 'migrated', database: true, enrollment: true });
    db.exec('ROLLBACK');
    const copy = new DatabaseSync(path.join(destination, 'memory.sqlite'), { readOnly: true });
    try {
      expect(copy.prepare('SELECT id FROM tasks').all().map(row => row.id)).toEqual(['task']);
    } finally { copy.close(); }
    expect(fs.readFileSync(path.join(destination, 'enrolled.json'), 'utf8')).toBe(enrollment);
    expect(fs.statSync(destination).mode & 0o077).toBe(0);
    expect(fs.statSync(path.join(destination, 'memory.sqlite')).mode & 0o077).toBe(0);
    expect(fs.statSync(path.join(destination, 'enrolled.json')).mode & 0o077).toBe(0);
    expect(db.prepare('SELECT id FROM tasks').all().map(row => row.id)).toEqual(['task']);
    expect(await migrateLegacyMemoryHome(legacy, destination)).toEqual({ status: 'destination-exists' });
  } finally { db.close(); }
});

test('refuses concurrent migrations and never overwrites an existing destination', async () => {
  const { legacy, destination } = fixture();
  const db = legacyDatabase(legacy);
  try {
    const first = migrateLegacyMemoryHome(legacy, destination);
    await expect(migrateLegacyMemoryHome(legacy, destination)).rejects.toThrow('Migration already in progress');
    await first;
    expect(await migrateLegacyMemoryHome(legacy, destination)).toEqual({ status: 'destination-exists' });
  } finally { db.close(); }
});

test('rejects unsafe enrollment and leaves no destination or lock behind', async () => {
  const { root, legacy, destination } = fixture();
  const db = legacyDatabase(legacy);
  try {
    fs.writeFileSync(path.join(legacy, 'enrolled.json'), '["invalid"]', { mode: 0o600 });
    await expect(migrateLegacyMemoryHome(legacy, destination)).rejects.toThrow('Invalid enrollment');
    expect(fs.existsSync(destination)).toBe(false);
    expect(fs.readdirSync(root)).toEqual(['.context-passport']);
  } finally { db.close(); }
});

test('rejects symlinked sources and does not replace populated destinations', async () => {
  const { legacy, destination } = fixture();
  fs.symlinkSync('/does-not-exist', path.join(legacy, 'passport.sqlite'));
  await expect(migrateLegacyMemoryHome(legacy, destination)).rejects.toThrow('private and owned');
  fs.mkdirSync(destination, { mode: 0o700 });
  fs.writeFileSync(path.join(destination, 'keep'), 'existing', { mode: 0o600 });
  expect(await migrateLegacyMemoryHome(legacy, destination)).toEqual({ status: 'destination-exists' });
  expect(fs.readFileSync(path.join(destination, 'keep'), 'utf8')).toBe('existing');
});

test('supports enrollment-only homes and missing legacy homes', async () => {
  const { legacy, destination } = fixture();
  expect(await migrateLegacyMemoryHome(path.join(legacy, 'missing'), destination)).toEqual({ status: 'no-legacy' });
  fs.writeFileSync(path.join(legacy, 'enrolled.json'), JSON.stringify(['b'.repeat(64)]), { mode: 0o600 });
  expect(await migrateLegacyMemoryHome(legacy, destination)).toEqual({ status: 'migrated', database: false, enrollment: true });
  expect(fs.readdirSync(destination)).toEqual(['enrolled.json']);
});
