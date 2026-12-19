import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
export const INIT_MIGRATION_PATH = path.join(currentDir, 'migrations', '0000_init.sql');

export async function loadInitMigrationSql(): Promise<string> {
  return readFile(INIT_MIGRATION_PATH, 'utf8');
}

export async function runMigrationsOnPool(pool: pg.Pool): Promise<void> {
  const migrationSql = await loadInitMigrationSql();
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        id         VARCHAR(128) PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    const existing = await client.query<{ id: string }>(
      'SELECT id FROM schema_migrations WHERE id = $1',
      ['0000_init'],
    );
    if (existing.rowCount === 0) {
      await client.query(migrationSql);
      await client.query('INSERT INTO schema_migrations (id) VALUES ($1)', ['0000_init']);
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function main(): Promise<void> {
  const connectionString = process.env['DATABASE_URL'];
  if (!connectionString) {
    throw new Error('DATABASE_URL is required to run migrations');
  }
  const pool = new pg.Pool({ connectionString });
  try {
    await runMigrationsOnPool(pool);
    console.info('Migrations applied cleanly.');
  } finally {
    await pool.end();
  }
}

const isDirectExecution =
  process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  main().catch((error: unknown) => {
    console.error('Migration failed:', error);
    process.exit(1);
  });
}
