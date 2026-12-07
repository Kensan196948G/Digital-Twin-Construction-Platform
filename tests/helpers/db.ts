import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Db, DbHandle } from '../../src/server/store/types';
import { createPgDb } from '../../src/server/store/pg';
import { createSqliteDb } from '../../src/server/store/sqlite';
import { createD1Db } from '../../src/server/store/d1';
import { FakeD1Database } from './fake-d1';

export function migrationFiles(): Array<{ version: string; statements: string[] }> {
  const dir = join(process.cwd(), 'db', 'migrations');
  return readdirSync(dir)
    .filter((file) => file.endsWith('.sql'))
    .sort()
    .map((file) => {
      const sql = readFileSync(join(dir, file), 'utf8');
      return {
        version: file.replace(/\.sql$/, ''),
        statements: sql
          .split(/;\s*\n/)
          .map((statement) => statement.trim())
          .filter((statement) => statement.length > 0)
          .map((statement) => `${statement};`),
      };
    });
}

export async function migrate(db: Db): Promise<void> {
  for (const file of migrationFiles()) {
    await db.batch(file.statements.map((statement) => ({ sql: statement })));
    await db.run('INSERT INTO schema_migrations (version, applied_at, note) VALUES (?, ?, ?)', [
      file.version,
      new Date().toISOString(),
      'test',
    ]);
  }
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

/** D1 アダプタ本体（prepare/bind/all/run/batch）を FakeD1 経由で検証する。 */
export async function createD1AdapterTestDatabase(): Promise<TestDatabase> {
  const fake = new FakeD1Database();
  const handle = createD1Db(fake);
  await handle.db.run('PRAGMA foreign_keys = ON');
  await migrate(handle.db);
  return {
    label: 'd1-adapter',
    handle: {
      db: handle.db,
      close: async () => {
        fake.raw.close();
      },
    },
    db: handle.db,
  };
}
