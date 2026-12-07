// Cloudflare Workers エントリポイント（プレビュー: D1）。
// /api/* は Worker、それ以外は静的アセット（SPA）が応答する。
import { createRemoteKeyProvider } from './access-jwt';
import { createApp, appConfigFromEnv } from './app';
import { createD1Db, type D1DatabaseLike } from './store/d1';

export interface Env {
  DB: D1DatabaseLike;
  ASSETS: { fetch(request: Request): Promise<Response> };
  APP_ENV?: string;
  APP_PASSWORD_SHA256?: string;
  SESSION_SECRET?: string;
  DEMO_MODE?: string;
  AUTH_MODE?: string;
  ADMIN_EMAIL?: string;
  USER_EMAIL?: string;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
}

// Access の署名鍵のキャッシュを isolate 内で使い回す（リクエストごとに作り直すと certs を毎回取得してしまう）。
const accessKeys = createRemoteKeyProvider();

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
      const handle = createD1Db(env.DB);
      const app = createApp({
        db: handle.db,
        config: appConfigFromEnv(env as unknown as Record<string, string | undefined>),
        accessKeys,
      });
      return app.fetch(request, env as unknown as Record<string, unknown>);
    }
    return env.ASSETS.fetch(request);
  },
};
