// PostgreSQL アダプタ。SQL は共通の `?` プレースホルダで書き、ここで `$n` に変換する。
import pg from 'pg';
import type { Db, DbHandle, DbStatement, Param } from './types';

/** SQL 中の `?` を `$1, $2, ...` に置換する（シングルクォート内は対象外）。 */
export function toPgPlaceholders(sql: string): string {
  let index = 0;
  let inString = false;
  let out = '';
  for (const ch of sql) {
    if (ch === "'") {
      inString = !inString;
      out += ch;
      continue;
    }
    if (ch === '?' && !inString) {
      index += 1;
      out += `$${index}`;
      continue;
    }
    out += ch;
  }
  return out;
}

export function createPgDb(connectionString: string): DbHandle {
  const pool = new pg.Pool({ connectionString, max: 5, connectionTimeoutMillis: 10_000 });

  const db: Db = {
    async all<T>(sql: string, params: Param[] = []): Promise<T[]> {
      const result = await pool.query(toPgPlaceholders(sql), params);
      return result.rows as T[];
    },
    async run(sql: string, params: Param[] = []): Promise<void> {
      await pool.query(toPgPlaceholders(sql), params);
    },
    async batch(statements: DbStatement[]): Promise<void> {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        for (const statement of statements) {
          await client.query(toPgPlaceholders(statement.sql), statement.params ?? []);
        }
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    },
  };

  return {
    db,
    async close() {
      await pool.end();
    },
  };
}
