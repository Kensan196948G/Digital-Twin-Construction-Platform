// Drawing-to-5D の画面をビルドする。出力: dist/d25/drawing-to-5d.html
// 既定は第1段階（単一HTML・通信なし）。D25_SERVER_MODE=1 のときだけ第2段階（社内サーバ版）として、
// 同期を有効にする meta を埋め込み、CSP の connect-src を同一オリジンへ許可する。
import { build } from 'esbuild';
import { execSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';

/** 配備物とコミットの照合用。環境変数 D25_BUILD_COMMIT（CI等）→ git の順。取れなければ unknown。 */
function commitOf() {
  const env = process.env.D25_BUILD_COMMIT;
  if (env && /^[0-9a-f]{7,40}$/.test(env)) return env;
  try {
    const sh = (c) =>
      execSync(c, { stdio: ['ignore', 'pipe', 'ignore'] })
        .toString()
        .trim();
    const head = sh('git rev-parse HEAD');
    // 未コミットの変更があるときは、HEAD と一致しない成果物だと分かるように -dirty を付ける。
    return sh('git status --porcelain --untracked-files=no') ? `${head}-dirty` : head;
  } catch {
    return 'unknown';
  }
}
const commit = commitOf();

// 第2段階（社内サーバ版）は、sync.ts が「この meta があるときだけ」通信を有効にする。
// 既定（第1段階）は meta を入れない＝同期は無効のまま。
const serverMode = process.env.D25_SERVER_MODE === '1';
const apiBaseMeta = serverMode ? '<meta name="d25-api-base" content="/api/v2">' : '';
const connectSrc = serverMode ? "'self'" : "'none'";

const css = `
body{margin:0;font-family:"Yu Gothic UI","Yu Gothic","Noto Sans JP",sans-serif;color:#12304A;background:#EAF3FB}
*{box-sizing:border-box}
#app{display:flex;min-height:100vh}
.menu{width:232px;background:#fff;border-right:1px solid #D2E3F1;padding:14px 12px;display:flex;flex-direction:column;gap:4px}
.logo{font-weight:700;font-size:17px;padding:6px 8px 12px}
.mi{min-height:44px;padding:0 10px;border:0;border-radius:8px;background:none;font:inherit;font-size:14px;color:#12304A;text-align:left;cursor:pointer}
.mi.on{background:#2B78C5;color:#fff;font-weight:700}
.main{flex:1;min-width:0}
.top{min-height:60px;background:#fff;border-bottom:1px solid #D2E3F1;display:flex;align-items:center;gap:16px;padding:0 18px;font-size:13px}
.top b{font-size:17px}.sp{flex:1}
.center{padding:16px 18px}
.col{display:flex;flex-direction:column;gap:12px}
.card{background:#fff;border:1px solid #D2E3F1;border-radius:12px;padding:14px 16px}
.card h3{margin:0 0 8px;font-size:14px}
.kpis{display:flex;gap:12px}.kpi{flex:1}.kpi .l{font-size:12px;color:#3F566B}.kpi .n{font-size:24px;font-weight:700;font-family:Consolas,monospace}
.btn{min-height:44px;border-radius:8px;border:0;font:inherit;font-size:14px;font-weight:700;padding:0 18px;cursor:pointer;margin:0 4px 0 0}
.pri{background:#2B78C5;color:#fff}.ok{background:#1D6B47;color:#fff}.no{background:#fff;color:#9E2A20;border:1.5px solid #C2362A}
.form{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
input,select{min-height:44px;border:1.5px solid #9DB6CB;border-radius:8px;padding:0 10px;font:inherit;background:#fff;color:#12304A}
table{width:100%;border-collapse:collapse;font-size:13px}th{text-align:left;color:#3F566B;padding:6px 8px;border-bottom:1px solid #D2E3F1}td{padding:7px 8px;border-bottom:1px solid #EAF1F7}
.tag{display:inline-block;padding:2px 8px;border-radius:4px;font-size:12px;font-weight:700;background:#FFF1D6;color:#8F5500;margin-left:8px}
.note{font-size:12px;color:#3F566B}.err{padding:10px;border-radius:8px;background:#FBE3E0;color:#9E2A20;margin-bottom:12px}
`;

const out = await build({
  entryPoints: ['src/d25-ui/app.ts'],
  bundle: true,
  minify: true,
  format: 'iife',
  target: 'es2022',
  platform: 'browser',
  write: false,
});
const js = out.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const html = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="d25-build-commit" content="${commit}">${apiBaseMeta}<title>Drawing-to-5D</title><style>${css}</style></head><body><div id="app"></div><script>${js}</script></body></html>`;
mkdirSync('dist/d25', { recursive: true });
writeFileSync('dist/d25/drawing-to-5d.html', html);
// 静的ホスティング用: ルートで開けるようにする。既定は通信なしをCSPでも強制する（connect-src 'none'）。
writeFileSync('dist/d25/index.html', html);
writeFileSync(
  'dist/d25/_headers',
  [
    '/*',
    `  Content-Security-Policy: default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data: blob:; media-src blob:; connect-src ${connectSrc}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
    '  X-Content-Type-Options: nosniff',
    '  Referrer-Policy: no-referrer',
    '  X-Frame-Options: DENY',
    '  Cache-Control: no-cache',
    '',
  ].join('\n'),
);
writeFileSync('dist/d25/version.json', JSON.stringify({ app: 'drawing-to-5d', commit }) + '\n');
console.log(
  `dist/d25/drawing-to-5d.html ${html.length} bytes commit=${commit.slice(0, 12)} mode=${serverMode ? 'server' : 'single-html'}`,
);
