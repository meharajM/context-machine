import { DatabaseSync } from 'node:sqlite';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';

export const legacyMemoryHome = () => path.join(os.homedir(), '.context-passport');

export type MigrationResult =
  | { status: 'migrated'; database: boolean; enrollment: boolean }
  | { status: 'no-legacy' | 'destination-exists' };

function stat(file: string): fs.Stats | undefined {
  try { return fs.lstatSync(file); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function privateDirectory(dir: string): boolean {
  const s = stat(dir);
  if (!s) return false;
  if (!s.isDirectory() || s.isSymbolicLink() || (process.getuid && s.uid !== process.getuid()) || (s.mode & 0o077))
    throw new Error('Migration directory must be private and owned');
  return true;
}

function privateFile(file: string): fs.Stats | undefined {
  const s = stat(file);
  if (s && (!s.isFile() || s.isSymbolicLink() || s.nlink !== 1 ||
      (process.getuid && s.uid !== process.getuid()) || (s.mode & 0o077)))
    throw new Error('Migration file must be private and owned');
  return s;
}

function enrollment(home: string): string | undefined {
  const file = path.join(home, 'enrolled.json');
  const s = privateFile(file);
  if (!s) return undefined;
  if (s.size > 1024 * 1024) throw new Error('Enrollment file too large');
  const text = fs.readFileSync(file, 'utf8');
  const entries: unknown = JSON.parse(text);
  if (!Array.isArray(entries) || !entries.every(x => typeof x === 'string' && /^[a-f0-9]{64}$/.test(x)))
    throw new Error('Invalid enrollment file');
  return text;
}

/**
 * Copy a point-in-time SQLite snapshot into a new private home. The original is
 * never removed. Stop legacy clients before switching to avoid later divergence.
 */
export async function migrateLegacyMemoryHome(legacyHome: string, memoryHome: string): Promise<MigrationResult> {
  const legacy = path.resolve(legacyHome);
  const destination = path.resolve(memoryHome);
  if (legacy === destination || destination.startsWith(legacy + path.sep) || legacy.startsWith(destination + path.sep))
    throw new Error('Migration homes must be separate');
  if (!privateDirectory(legacy)) return { status: 'no-legacy' };
  // Resolve the parent before creating anything, so aliases cannot overlap.
  const parent = fs.realpathSync(path.dirname(destination));
  if (parent !== path.dirname(destination) || fs.realpathSync(legacy) !== legacy)
    throw new Error('Migration paths must be canonical');
  const lock = path.join(parent, '.' + path.basename(destination) + '.migration-lock');
  try { fs.mkdirSync(lock, { mode: 0o700 }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('Migration already in progress');
    throw error;
  }
  let stage: string | undefined;
  try {
    if (privateDirectory(destination) && fs.readdirSync(destination).length) return { status: 'destination-exists' };
    const source = path.join(legacy, 'passport.sqlite');
    const dbStat = privateFile(source);
    for (const suffix of ['-wal', '-shm', '-journal']) privateFile(source + suffix);
    stage = fs.mkdtempSync(path.join(parent, '.context-memory-migration-'));
    fs.chmodSync(stage, 0o700);
    if (dbStat) {
      const target = path.join(stage, 'memory.sqlite');
      fs.writeFileSync(target, '', { mode: 0o600, flag: 'wx' });
      const sqlite = await import('node:sqlite');
      if (typeof sqlite.backup !== 'function') throw new Error('SQLite backup requires Node 22.16 or newer');
      const db = new DatabaseSync(source, { readOnly: true });
      try {
        const version = db.prepare('PRAGMA user_version').get() as { user_version: number };
        if (version.user_version < 1 || version.user_version > 2) throw new Error('Unsupported legacy database version');
        await sqlite.backup(db, target);
      } finally { db.close(); }
      fs.chmodSync(target, 0o600);
      const copy = new DatabaseSync(target, { readOnly: true });
      try {
        const check = copy.prepare('PRAGMA quick_check').get() as { quick_check: string };
        if (check.quick_check !== 'ok' || copy.prepare('PRAGMA foreign_key_check').all().length)
          throw new Error('Invalid migrated database');
      } finally { copy.close(); }
    }
    const entries = enrollment(legacy);
    if (entries !== undefined) fs.writeFileSync(path.join(stage, 'enrolled.json'), entries, { mode: 0o600, flag: 'wx' });
    if (!dbStat && privateFile(source)) throw new Error('Legacy database changed during migration');
    if (!dbStat && entries === undefined) return { status: 'no-legacy' };
    // Publish the database and enrollment together. A populated destination
    // cannot be replaced by a directory rename.
    fs.renameSync(stage, destination);
    stage = undefined;
    return { status: 'migrated', database: !!dbStat, enrollment: entries !== undefined };
  } finally {
    if (stage) fs.rmSync(stage, { recursive: true, force: true });
    fs.rmdirSync(lock);
  }
}
