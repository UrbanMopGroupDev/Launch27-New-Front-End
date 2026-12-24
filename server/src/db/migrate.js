// Versioned, forward-only SQL migrations.
//
// Files live in server/migrations as NNNN_name.sql and run in order, each in its own
// transaction. Applied versions are recorded in schema_migrations with a checksum, so an
// already-applied file that was edited later is detected and the run fails instead of
// silently diverging. On Postgres an advisory lock stops two deploys migrating at once.
//
// Rules (see docs/database.md): never edit an applied migration — add a new one; make
// changes backwards compatible with the previous release (expand → migrate → contract).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../migrations');
const LOCK_KEY = 727_270_001; // arbitrary, constant advisory-lock id for this app

export function loadMigrations(dir = MIGRATIONS_DIR) {
  return fs
    .readdirSync(dir)
    .filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f))
    .sort()
    .map((file) => {
      const sql = fs.readFileSync(path.join(dir, file), 'utf8');
      return { version: file.slice(0, 4), name: file.replace(/\.sql$/, ''), sql, checksum: crypto.createHash('sha256').update(sql).digest('hex') };
    });
}

// PGlite's query() takes one statement at a time. Comments (whole-line and trailing) are
// removed first so a ';' inside a comment doesn't split a statement. Migrations must not
// put '--' or ';' inside string literals.
export function splitStatements(sql) {
  return sql
    .split('\n')
    .map((line) => line.replace(/--.*$/, ''))
    .join('\n')
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
}

async function ensureTable(db) {
  await db.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version text PRIMARY KEY,
    name text NOT NULL,
    checksum text NOT NULL,
    applied_at timestamptz NOT NULL DEFAULT now()
  )`);
}

// Migrations replaced by another file with the same SQL, after they had applied somewhere:
// old name -> the file that replaces it, and the old file's checksum. develop's
// 0063_complaint_delete (on the dev database only) is the same change production has as
// 0071_complaint_records_deleted. Only a record whose checksum is the old file's is touched, so
// a record always describes the SQL that ran: it moves to the new file, or, when the new file is
// already recorded too, it goes (its SQL is in the new file). The number it frees then takes
// production's file.
export const REPLACED = {
  '0063_complaint_delete': { by: '0071_complaint_records_deleted', checksum: '77ebe50d304dadb30848b13b8a37d1e434a00389b873a838cddc430ca18d8a37' },
  // develop's Google review note (on the dev database as 0077) and the hotfix to main's
  // 0077_own_signature took the same number on the same day. Production has 0077_own_signature, so
  // it keeps the number; the Google review file is 0078, with the same statement (the checksum below
  // is the 0077 file's, as the dev database recorded it).
  '0077_google_review_note_only': { by: '0078_google_review_note_only', checksum: '9d82960d7b81268c69b8c646a0c4a42bbf04e392a2a83eca41be703410ebfcc4' },
};

async function followReplaced(db, migrations) {
  for (const [from, { by, checksum }] of Object.entries(REPLACED)) {
    const file = migrations.find((m) => m.name === by);
    if (!file) continue;
    const moved = await db.query(
      `UPDATE schema_migrations SET version = $1, name = $2, checksum = $3
        WHERE name = $4 AND checksum = $5 AND NOT EXISTS (SELECT 1 FROM schema_migrations WHERE version = $1)
        RETURNING version`,
      [file.version, file.name, file.checksum, from, checksum],
    );
    if (moved.rows?.length) console.log(`migrations: ${from} is now recorded as ${by} (same SQL)`);
    const dropped = await db.query(
      `DELETE FROM schema_migrations WHERE name = $1 AND checksum = $2
        AND EXISTS (SELECT 1 FROM schema_migrations WHERE version = $3 AND name = $4)
        RETURNING version`,
      [from, checksum, file.version, file.name],
    );
    if (dropped.rows?.length) console.log(`migrations: ${from} record removed (${by} is recorded, same SQL)`);
  }
}

export async function migrationStatus(db, migrations = loadMigrations()) {
  await ensureTable(db);
  await followReplaced(db, migrations);
  const applied = new Map((await db.query('SELECT version, name, checksum, applied_at FROM schema_migrations')).rows.map((r) => [r.version, r]));
  return migrations.map((m) => {
    const a = applied.get(m.version);
    return { version: m.version, name: m.name, state: !a ? 'pending' : a.checksum === m.checksum ? 'applied' : 'changed', appliedAt: a?.applied_at || null };
  });
}

/** Apply pending migrations. Returns the names applied. Throws if an applied file changed. */
export async function runMigrations(db, { migrations = loadMigrations(), log = () => {} } = {}) {
  const lock = db.kind === 'postgres';
  if (lock) await db.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
  try {
    const status = await migrationStatus(db, migrations);
    const changed = status.filter((s) => s.state === 'changed');
    if (changed.length) throw new Error(`Applied migration(s) were edited: ${changed.map((c) => c.name).join(', ')}. Add a new migration instead.`);
    const applied = [];
    for (const m of migrations) {
      if (status.find((s) => s.version === m.version)?.state !== 'pending') continue;
      log(`applying ${m.name}`);
      await db.tx(async (q) => {
        if (db.kind === 'pglite') for (const stmt of splitStatements(m.sql)) await q.query(stmt);
        else await q.query(m.sql);
        await q.query('INSERT INTO schema_migrations (version, name, checksum) VALUES ($1, $2, $3)', [m.version, m.name, m.checksum]);
      });
      applied.push(m.name);
    }
    return applied;
  } finally {
    if (lock) await db.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]);
  }
}
