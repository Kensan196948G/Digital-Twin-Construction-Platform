// Node 用エントリポイント（ローカル検証: PostgreSQL）。Cloudflare Workers では worker.ts を使う。
import { existsSync, readFileSync } from 'node:fs';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { createApp, appConfigFromEnv } from './app';
import { createPgDb } from './store/pg';

function loadDotEnv(path = '.env'): void {
  if (!existsSync(path)) return;
  for (const rawLine of readFileSync(path, 'utf8').split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const index = line.indexOf('=');
    if (index <= 0) continue;
    const key = line.slice(0, index).trim();
    const value = line
      .slice(index + 1)
      .trim()
      .replace(/^"(.*)"$/, '$1');
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

loadDotEnv();

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  console.error('DATABASE_URL が未設定です。.env.example を参照してください。');
  process.exit(1);
}

const config = appConfigFromEnv(process.env);
const handle = createPgDb(databaseUrl);
const app = createApp({ db: handle.db, config });

// ビルド済みクライアントがあれば配信する（開発時は Vite が 5173 で配信）。
app.use('*', serveStatic({ root: './dist/client' }));
app.get('*', serveStatic({ path: './dist/client/index.html' }));

const port = Number(process.env.PORT ?? 8787);
const hostname = process.env.HOST ?? '127.0.0.1';

let safeTarget = 'unknown';
try {
  const url = new URL(databaseUrl);
  safeTarget = `${url.hostname}:${url.port || '5432'}${url.pathname}`;
} catch {
  // 表示用の整形に失敗しても起動は続ける
}

serve({ fetch: app.fetch, port, hostname }, (info: { port: number }) => {
  console.log(`[dtcp] http://${hostname}:${info.port} (env=${config.appEnv}, db=${safeTarget})`);
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void handle.close().finally(() => process.exit(0));
  });
}
