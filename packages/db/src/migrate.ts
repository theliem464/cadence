import { config } from 'dotenv';
import { resolve } from 'path';
import { readdirSync, readFileSync } from 'fs';
import { Client } from 'pg';

config({ path: resolve(__dirname, '../../../.env'), override: false });

const DEFAULT_MIGRATIONS_DIR = resolve(__dirname, '../migrations');

/**
 * Applies raw SQL migrations in filename order, tracking applied files in `_migrations`.
 * Each file runs in its own transaction (PostgreSQL DDL is transactional).
 */
export async function runMigrations(
  databaseUrl: string,
  migrationsDir: string = DEFAULT_MIGRATIONS_DIR,
): Promise<string[]> {
  if (!databaseUrl) throw new Error('DATABASE_URL is required to run migrations');
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query(
      'CREATE TABLE IF NOT EXISTS _migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())',
    );
    const files = readdirSync(migrationsDir)
      .filter((f) => f.endsWith('.sql'))
      .sort();
    const appliedRes = await client.query<{ name: string }>('SELECT name FROM _migrations');
    const applied = new Set(appliedRes.rows.map((r) => r.name));
    const newlyApplied: string[] = [];
    for (const file of files) {
      if (applied.has(file)) continue;
      const sql = readFileSync(resolve(migrationsDir, file), 'utf8');
      try {
        await client.query('BEGIN');
        await client.query(sql);
        await client.query('INSERT INTO _migrations (name) VALUES ($1)', [file]);
        await client.query('COMMIT');
        newlyApplied.push(file);
      } catch (err) {
        await client.query('ROLLBACK');
        throw new Error(`Migration ${file} failed: ${(err as Error).message}`);
      }
    }
    return newlyApplied;
  } finally {
    await client.end();
  }
}

/** Drops and recreates the public schema, then re-applies every migration. Dev/test only. */
export async function resetDatabase(databaseUrl: string): Promise<string[]> {
  if (!databaseUrl) throw new Error('DATABASE_URL is required to reset the database');
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query('DROP SCHEMA IF EXISTS public CASCADE');
    await client.query('CREATE SCHEMA public');
  } finally {
    await client.end();
  }
  return runMigrations(databaseUrl);
}

if (require.main === module) {
  runMigrations(process.env.DATABASE_URL ?? '')
    .then((files) => {
      // eslint-disable-next-line no-console
      console.log(files.length ? `Applied migrations: ${files.join(', ')}` : 'No pending migrations');
    })
    .catch((err) => {
      // eslint-disable-next-line no-console
      console.error(err);
      process.exit(1);
    });
}