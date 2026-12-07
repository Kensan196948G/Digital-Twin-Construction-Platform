// デモデータ投入（PostgreSQL）。--reset はデモ用DB専用のガード付き。
import { createPgDb } from '../src/server/store/pg';
import { seedDemo } from '../src/server/domain/demo';
import { loadDotEnv, requireEnv } from './env';

loadDotEnv();
const databaseUrl = requireEnv('DATABASE_URL');
const reset = process.argv.includes('--reset');
if (reset && process.env.ALLOW_DEMO_RESET !== '1') {
  console.error('--reset には ALLOW_DEMO_RESET=1 が必要です（デモDB専用）。');
  process.exit(1);
}

const handle = createPgDb(databaseUrl);
try {
  const result = await seedDemo(handle.db, { reset });
  if (!result.seeded) {
    console.log(`seed skipped: ${result.projectId} は既に存在します（--reset で再投入）`);
  } else {
    console.log(`seed complete: ${result.projectId} / snapshots=${result.snapshots}`);
  }
} finally {
  await handle.close();
}
