// テスト用の SQLite アダプタ（Node 組み込み node:sqlite）。
// D1 と同じ SQLite 方言で共通 SQL を検証するために使う。
import { DatabaseSync } from 'node:sqlite';
import type { Db, DbHandle, DbStatement, Param } from './types';

export function createSqliteDb(path = ':memory:'): DbHandle {
  const database = new DatabaseSync(path);
  database.exec('PRAGMA foreign_keys = ON');

  const db: Db = {
    async all<T>(sql: string, params: Param[] = []): Promise<T[]> {
      return database.prepare(sql).all(...params) as T[];
    },
    async run(sql: string, params: Param[] = []): Promise<void> {
      database.prepare(sql).run(...params);
    },
    async batch(statements: DbStatement[]): Promise<void> {
      database.exec('BEGIN');
      try {
        for (const statement of statements) {
          database.prepare(statement.sql).run(...(statement.params ?? []));
        }
        database.exec('COMMIT');
      } catch (error) {
        database.exec('ROLLBACK');
        throw error;
      }
    },
  };

  return {
    db,
    async close() {
      database.close();
    },
  };
}
