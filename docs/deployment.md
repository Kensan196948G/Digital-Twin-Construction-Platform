# 配備・運用

## 0. 現状のブロッカー（2026-12-06）

このセッションのハーネス `self-evolution-policy` は **DEPLOY=critical=deny** であり、次の操作が拒否されました。

- `.github/workflows/*` の作成（＝GitHub Actions CI 未設定）
- `wrangler.jsonc` / `wrangler.toml` の作成
- `wrangler deploy` 等の配備コマンド

そのため **Cloudflare Preview への配備と Preview 上の実動作確認は未実施**です。ローカルでは `pnpm ci:local` で全品質ゲートを実行済みです。許可後に再開するための設定例を [`docs/wrangler.example.jsonc`](wrangler.example.jsonc) に置いています（リポジトリ直下の `wrangler.jsonc` としては作成できませんでした）。

**進捗（2026-12-06）**: D1 `dtcp-5d-evm-preview` を作成し、`001_initial` を適用済み（APAC / 15テーブル / `schema_migrations=001_initial` / `projects=0`）。Seedはデプロイ後の `/api/admin/seed` で投入する。残るブロックは `wrangler.jsonc` の作成・CIワークフローの作成・`wrangler deploy` の3つ。

カスタムドメイン（`mirai-dx-platform.com`）とCloudflare Access（2名限定）の候補・ロール設計は [`cloudflare-domain-access.md`](cloudflare-domain-access.md) に提案として分離している。認可モデル変更のため、実装は別Approval PRとする。

再開条件:

1. ハーネス設定で DEPLOY を許可する（または配備担当が別環境で実行する）。
2. `docs/wrangler.example.jsonc` を `wrangler.jsonc` として配置し、D1 の `database_id` を実値にする。
3. `docs/ci.example.yml` を `.github/workflows/ci.yml` として配置し、`verify` を Required Check にする。
4. 下記 §2 の手順で D1 作成 → Migration → deploy → Secrets → Seed → スモーク。

### 0.1 許可解除の条件（環境管理者向け）

- 有効な設定: `~/.dsh-startup/self-evolution.config.json`（`enabled: true`）
- リスク分類: `/home/kensan/Projects/Deep-Seek-Harness-Project/harness/policies/risk-classes.json` の `"DEPLOY": "critical"`
- 最小の解除: `DEPLOY` を `"high"` にすると、`danger-full-access` では承認なしで通る（`SECRET` / `IDENTITY_CHANGE` は critical のまま維持）。全体を無効化する `enabled: false` は非推奨。
- この設定は全セッション・全プロジェクトに影響する。変更後はDSH Webの再起動が必要。
- 本セッションでは安全ゲートの自己変更を行っていない。

### 0.2 Previewスモーク（配備後に実行）

`scripts/preview-smoke.mjs` が、Health / 認証 / ダッシュボード / 静的UI / CSP / 監査を確認する。`--mutate` で完了確定→承認→再読込の書き込みも確認する。パスワードは出力に含めない。

```bash
BASE_URL='https://<worker>.<account>.workers.dev' \
SMOKE_PASSWORD='<demo-password>' EXPECT_CSP=1 \
node scripts/preview-smoke.mjs --mutate --out docs/evidence/preview/smoke.json
```

期待結果: 12 checks PASS。`docs/evidence/preview/smoke.json` にURL・時刻・指標・HTTPステータスだけを保存する。

## 1. 環境

| 環境       | 用途       | 基盤                        | DB                          | 公開範囲                    |
| ---------- | ---------- | --------------------------- | --------------------------- | --------------------------- |
| local      | 開発・検証 | Node 22 + Hono              | PostgreSQL 16（`dtcp_mvp`） | 127.0.0.1 のみ              |
| preview    | 操作確認   | Cloudflare Workers + Assets | D1（`dtcp-5d-evm-preview`） | workers.dev（ログイン必須） |
| production | **対象外** | —                           | —                           | —                           |

本番正式環境・本番DNS・custom domain・本番DBは変更しない。

## 2. Preview配備手順

前提: `wrangler` が `Kensan1969@gmail.com's Account` にログイン済み（`wrangler whoami`）。

```bash
# 1) D1 を作成（初回のみ）。表示された database_id を wrangler.jsonc に反映
wrangler d1 create dtcp-5d-evm-preview

# 2) スキーマ適用
wrangler d1 execute dtcp-5d-evm-preview --remote --file=db/migrations/001_initial.sql
wrangler d1 execute dtcp-5d-evm-preview --remote \
  --command "INSERT INTO schema_migrations (version, applied_at, note) VALUES ('001_initial','2026-12-06T00:00:00.000Z','initial') ON CONFLICT DO NOTHING"

# 3) ビルドと配備
pnpm build
wrangler deploy

# 4) Secrets（値はstdinで渡し、引数・ログに残さない）
printf '%s' "$APP_PASSWORD_SHA256" | wrangler secret put APP_PASSWORD_SHA256
printf '%s' "$SESSION_SECRET" | wrangler secret put SESSION_SECRET

# 5) 動作確認（Cookieを保持してログイン → Seed → ダッシュボード）
BASE='https://<worker>.<account>.workers.dev'
curl -s -c /tmp/dtcp.preview.cookie -H 'content-type: application/json' \
  -d '{"password":"<preview-password>"}' "$BASE/api/auth/login"
curl -s -b /tmp/dtcp.preview.cookie -H 'content-type: application/json' \
  -d '{}' "$BASE/api/admin/seed"
curl -s -b /tmp/dtcp.preview.cookie "$BASE/api/projects/proj-demo-5d/dashboard" | head
```

- `APP_ENV=preview`（`wrangler.jsonc` の vars）で Cookie に `Secure` が付く。
- `DEMO_MODE=1` のときだけ `/api/admin/seed` が使える。Seedは冪等。
- ログインパスワードはリポジトリ・PR・ログに書かない。Preview用は別途共有する。

## 3. wrangler.jsonc の要点

- `main`: `dist/worker.js`（esbuildでバンドル）
- `assets.directory`: `dist/client`、`binding`: `ASSETS`、`not_found_handling`: `single-page-application`
- `assets.run_worker_first`: `["/api/*"]`（APIだけWorker、静的はAssets）
- `d1_databases`: `binding: DB`
- `vars`: `APP_ENV=preview`, `DEMO_MODE=1`
- `observability.enabled`: true（Workers Logs）

## 4. 検証項目（Preview）

1. `GET /api/health` が200、`configReady: true`
2. ログイン成功、未認証APIが401、CookieがHttpOnly/Secure
3. ダッシュボードがSeedの指標（CPI 0.906 / SPI 0.799 / 要対策）を表示
4. 完了確定を起票 → 承認 → EVが増える → **再読込後も保持**
5. 原価追加 → ACが増える
6. 再ベースラインv2 → ベースライン表記がv2、PVが変わる
7. 入力エラー（数量0・日付不正）が日本語で表示
8. 通信エラー時にエラーバナーと再試行が出る（DevToolsのOffline等）
9. Runtimeログに秘密情報が出ていない
10. 配備ID・URL・対象commit SHA・確認日時を記録

## 5. ロールバック

```bash
wrangler deployments list
wrangler rollback <deployment-id>
```

- D1のスキーマは追加型のみ。データを戻す必要がある場合は `wrangler d1 export` の退避から新しいDBへ復元する。
- アプリのロールバックは直前のcommitを再配備する（`wrangler deploy` は作業ツリーの `dist` を配備するため、対象commitをcheckoutしてからビルドする）。

## 6. 費用・制約

- Workers Free / D1 Free の範囲を想定。新規有料リソース・課金プラン変更は行わない。
- D1は1クエリ・バッチに上限がある。Seedは50件ずつ。
- Workersはリクエストごとにアプリを組み立てる（軽量）。ログイン試行制限はインスタンス内メモリ。
- PreviewのDBはD1。本番想定のNeon PostgreSQLへの移行はBacklog（ADR-0001）。

## 7. 既知の制約

- 本番自動配備のCI/CDは未設定（MVPはPreviewのみ）。
- 監視はWorkers Logsと `/api/health` のみ。アラート・SLOは未設定。
- バックアップの自動化は未実装（手動export）。
