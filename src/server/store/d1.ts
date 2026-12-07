// Cloudflare D1 アダプタ。SQL は PostgreSQL と同じ `?` プレースホルダを使う。
import type { Db, DbHandle, DbStatement, Param } from './types';

/** D1 の最小構造的型（@cloudflare/workers-types のグローバル型と衝突させない）。 */
export interface D1ResultLike<T = Record<string, unknown>> {
  results?: T[];
  success?: boolean;
}

export interface D1StatementLike {
  bind(...values: unknown[]): D1StatementLike;
  all<T = Record<string, unknown>>(): Promise<D1ResultLike<T>>;
  run(): Promise<unknown>;
}

export interface D1DatabaseLike {
  prepare(sql: string): D1StatementLike;
  batch(statements: D1StatementLike[]): Promise<unknown[]>;
}

const BATCH_SIZE = 50;

export function createD1Db(d1: D1DatabaseLike): DbHandle {
  function prepare(statement: DbStatement): D1StatementLike {
    const stmt = d1.prepare(statement.sql);
    return statement.params && statement.params.length > 0 ? stmt.bind(...statement.params) : stmt;
  }

  const db: Db = {
    async all<T>(sql: string, params: Param[] = []): Promise<T[]> {
      const stmt = params.length > 0 ? d1.prepare(sql).bind(...params) : d1.prepare(sql);
      const result = await stmt.all<T>();
      return result.results ?? [];
    },
    async run(sql: string, params: Param[] = []): Promise<void> {
      const stmt = params.length > 0 ? d1.prepare(sql).bind(...params) : d1.prepare(sql);
      await stmt.run();
    },
    async batch(statements: DbStatement[]): Promise<void> {
      for (let i = 0; i < statements.length; i += BATCH_SIZE) {
        const chunk = statements.slice(i, i + BATCH_SIZE).map(prepare);
        if (chunk.length > 0) await d1.batch(chunk);
      }
    },
  };

  return { db, async close() {} };
}
