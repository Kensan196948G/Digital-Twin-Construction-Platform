// テスト用の D1 互換フェイク。node:sqlite の上に D1 の prepare/bind/all/run/batch を実装し、
// src/server/store/d1.ts のアダプタ本体をそのまま検証する。
import { DatabaseSync } from 'node:sqlite';
import type { D1DatabaseLike, D1StatementLike } from '../../src/server/store/d1';
import type { Param } from '../../src/server/store/types';

class FakeD1Statement implements D1StatementLike {
  private readonly database: DatabaseSync;
  private readonly sql: string;
  private readonly params: Param[];

  constructor(database: DatabaseSync, sql: string, params: Param[] = []) {
    this.database = database;
    this.sql = sql;
    this.params = params;
  }

  bind(...values: unknown[]): D1StatementLike {
    return new FakeD1Statement(this.database, this.sql, values as Param[]);
  }

  async all<T = Record<string, unknown>>(): Promise<{ results?: T[] }> {
    const rows = this.database.prepare(this.sql).all(...this.params);
    return { results: rows as T[] };
  }

  async run(): Promise<unknown> {
    return this.database.prepare(this.sql).run(...this.params);
  }
}

export class FakeD1Database implements D1DatabaseLike {
  readonly raw = new DatabaseSync(':memory:');

  prepare(sql: string): D1StatementLike {
    return new FakeD1Statement(this.raw, sql);
  }

  async batch(statements: D1StatementLike[]): Promise<unknown[]> {
    this.raw.exec('BEGIN');
    try {
      for (const statement of statements) {
        await statement.run();
      }
      this.raw.exec('COMMIT');
    } catch (error) {
      this.raw.exec('ROLLBACK');
      throw error;
    }
    return [];
  }
}
