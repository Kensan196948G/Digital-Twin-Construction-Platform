import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Db, DbHandle } from '../../src/server/store/types';
import { createPgDb } from '../../src/server/store/pg';
import { createSqliteDb } from '../../src/server/store/sqlite';

export function migrationStatements(): string[] {
  const sql = readFileSync(join(process.cwd(), 'db', 'migrations', '001_initial.sql'), 'utf8');
  return sql
    .split(/;\s*\n/)
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0)
    .map((statement) => `${statement};`);
}

export async function migrate(db: Db): Promise<void> {
  await db.batch(migrationStatements().map((statement) => ({ sql: statement })));
  await db.run('INSERT INTO schema_migrations (version, applied_at, note) VALUES (?, ?, ?)', [
    '001_initial',
    new Date().toISOString(),
    'test',
  ]);
}

export interface TestDatabase {
  label: string;
  handle: DbHandle;
  db: Db;
}

function databaseNameOf(connectionString: string): string {
  const url = new URL(connectionString);
  return url.pathname.replace(/^\//, '');
}

/**
 * PostgreSQL のテストDBを初期化する。
 * 誤って開発/本番DBを破壊しないよう、DB名に dtcp_test を含む場合のみ実行する。
 */
export async function createPgTestDatabase(): Promise<TestDatabase> {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) {
    throw new Error(
      'TEST_DATABASE_URL が未設定です（例: postgresql:///dtcp_test?host=/var/run/postgresql）',
    );
  }
  const name = databaseNameOf(url);
  if (!name.startsWith('dtcp_test')) {
    throw new Error(`テストDB名は dtcp_test で始まる必要があります: ${name}`);
  }
  const handle = createPgDb(url);
  await handle.db.run('DROP SCHEMA public CASCADE');
  await handle.db.run('CREATE SCHEMA public');
  await migrate(handle.db);
  return { label: 'postgres', handle, db: handle.db };
}

export async function createSqliteTestDatabase(): Promise<TestDatabase> {
  const handle = createSqliteDb(':memory:');
  await migrate(handle.db);
  return { label: 'sqlite', handle, db: handle.db };
}
