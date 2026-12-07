// マイグレーション適用（PostgreSQL）。db/migrations/*.sql を名前順に適用し、
// schema_migrations に記録する。適用済みのファイルは再実行しない。
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createPgDb } from '../src/server/store/pg';
import { loadDotEnv, requireEnv } from './env';

loadDotEnv();
const databaseUrl = requireEnv('DATABASE_URL');
const handle = createPgDb(databaseUrl);
const { db } = handle;

function statementsOf(sql: string): string[] {
  return sql
    .split(/;\s*\n/)
    .map((statement) => statement.trim())
    .filter((statement) => statement.length > 0)
    .map((statement) => `${statement};`);
}

try {
  await db.run(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
       version TEXT PRIMARY KEY,
       applied_at TEXT NOT NULL,
       note TEXT NOT NULL DEFAULT ''
     )`,
  );
  const applied = new Set(
    (await db.all<{ version: string }>('SELECT version FROM schema_migrations')).map(
      (row) => row.version,
    ),
  );
  const dir = join(process.cwd(), 'db', 'migrations');
  const files = readdirSync(dir)
    .filter((file) => file.endsWith('.sql'))
    .sort();
  let count = 0;
  for (const file of files) {
    const version = file.replace(/\.sql$/, '');
    if (applied.has(version)) {
      console.log(`- skip ${version} (applied)`);
      continue;
    }
    const sql = readFileSync(join(dir, file), 'utf8');
    const statements = statementsOf(sql);
    await db.batch([
      ...statements.map((statement) => ({ sql: statement })),
      {
        sql: 'INSERT INTO schema_migrations (version, applied_at, note) VALUES (?, ?, ?)',
        params: [version, new Date().toISOString(), `applied ${statements.length} statements`],
      },
    ]);
    console.log(`+ applied ${version} (${statements.length} statements)`);
    count += 1;
  }
  console.log(`migration complete: ${count} applied, ${files.length} total`);
} finally {
  await handle.close();
}
