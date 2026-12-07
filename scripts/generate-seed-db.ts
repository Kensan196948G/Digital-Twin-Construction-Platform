// D1へ投入するSeed SQLを作るための一時SQLite DBを生成する。
// 実メールは SEED_ADMIN_EMAIL / SEED_USER_EMAIL で渡し、標準出力には出さない。
// 生成物（/tmp/dtcp-seed.db）は一時ファイル。D1投入後に削除する。
import { chmodSync, existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { createSqliteDb } from '../src/server/store/sqlite';
import { seedDemo } from '../src/server/domain/demo';

const out = process.argv[2] ?? '/tmp/dtcp-seed.db';
if (existsSync(out)) rmSync(out);

const admin = process.env.SEED_ADMIN_EMAIL ?? '';
const user = process.env.SEED_USER_EMAIL ?? '';
if (!admin || !user) {
  throw new Error('SEED_ADMIN_EMAIL / SEED_USER_EMAIL が必要です');
}

const handle = createSqliteDb(out);
try {
  chmodSync(out, 0o600);
  const dir = join(process.cwd(), 'db', 'migrations');
  const files = readdirSync(dir)
    .filter((file) => file.endsWith('.sql'))
    .sort();
  for (const file of files) {
    const sql = readFileSync(join(dir, file), 'utf8');
    const statements = sql
      .split(/;\s*\n/)
      .map((statement) => statement.trim())
      .filter((statement) => statement.length > 0)
      .map((statement) => `${statement};`);
    await handle.db.batch(statements.map((statement) => ({ sql: statement })));
  }
  const result = await seedDemo(handle.db, {
    users: [
      { email: admin, role: 'admin', displayName: '管理者' },
      { email: user, role: 'user', displayName: '利用者' },
    ],
  });
  console.log(`seed db ready: ${out} project=${result.projectId} snapshots=${result.snapshots}`);
} finally {
  await handle.close();
}
