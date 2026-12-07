# 配備・運用

## 0. 現状のブロッカー（2026-12-06）

このセッションのハーネス `self-evolution-policy` は **DEPLOY=critical=deny** であり、次の操作が拒否されました。

- `.github/workflows/*` の作成（＝GitHub Actions CI 未設定）
- `wrangler.jsonc` / `wrangler.toml` の作成
- `wrangler deploy` 等の配備コマンド

（2026-12-06 時点の記録。その後 Staging には配備済みで、現状は §0.3 の表が正）そのため当時は **Cloudflare Preview への配備と実動作確認が未実施**でした。ローカルでは `pnpm ci:local` で全品質ゲートを実行済みです。

**進捗（2026-12-06）**:

- D1 `dtcp-5d-evm-preview` を作成し、`001_initial` と `002_app_users` を適用済み（APAC / 16テーブル / `projects=0` / `app_users` 空）。
- カスタムドメインは `evm-stg.mirai-dx-platform.com`（Staging）を採用。`evm.mirai-dx-platform.com` は D25 第1段階（承認PR #21）が使用中で、旧MVPの本番化は対象外。
- 2026-12-06 時点の記録（履歴）: Access 2名限定と admin/user ロールは実装・ローカル検証済み。当時は Accessアプリの作成とWorker配備が未実施だった。その後 Staging（`evm-stg`）には Accessアプリ作成・Worker配備・Seed 適用が済み、CI は #14 で設定済み（下の §0.3 の表が現状）。この PR のコード（JWT 検証）は未配備。

### 0.1 許可解除の条件（環境管理者向け）

- 有効な設定: `~/.dsh-startup/self-evolution.config.json`（`enabled: true`）
- リスク分類: `/home/kensan/Projects/Deep-Seek-Harness-Project/harness/policies/risk-classes.json` の `"DEPLOY": "critical"`
- 最小の解除: `DEPLOY` を `"high"` にすると、`danger-full-access` では承認なしで通る（`SECRET` / `IDENTITY_CHANGE` は critical のまま維持）。全体を無効化する `enabled: false` は非推奨。
- この設定は全セッション・全プロジェクトに影響する。変更後はDSH Webの再起動が必要。
- 本セッションでは安全ゲートの自己変更を行っていない。

### 0.2 Accessモードのスモーク

PreviewはCloudflare Access（One-time PIN）で保護するため、`scripts/preview-smoke.mjs` のパスワードログインは使えない。Previewでは次のいずれかで確認する。

1. **手動ブラウザE2E（推奨）**: Accessで2名がログイン → ダッシュボード → 完了確定 → 承認（管理者）→ 再読込 → 利用者403。
2. 自動化する場合はAccessサービストークンと、アプリ側のサービスID→ロール対応を別途設計する（本MVPでは未実装）。

`scripts/preview-smoke.mjs` はローカル（`AUTH_MODE=password`）のAPIスモークとして使う。ローカルdry-runは12/12 PASS済み。

### 0.3 Staging配備結果（2026-12-06）

| 項目             | 実測値                                                                                                                |
| ---------------- | --------------------------------------------------------------------------------------------------------------------- |
| URL              | **https://evm-stg.mirai-dx-platform.com**                                                                             |
| Worker           | `dtcp-5d-evm-preview` / version `4a9d9704-92f4-4526-91db-5786dabf8add`                                                |
| カスタムドメイン | `evm-stg.mirai-dx-platform.com`（Workers custom domain）                                                              |
| Accessアプリ     | `5D EVM (MVP/Staging)` / ID `af140e34-4ea0-4308-801a-0819b429fdcb`                                                    |
| Accessグループ   | `5D EVM Users` / ID `8208b418-6882-48a6-befc-7d41640845b2`（include 2名）                                             |
| Accessポリシー   | `Allow 5D EVM users` / ID `d717ea16-2bb0-4701-8a6e-91653faa69c9`（allow / group参照）                                 |
| Accessゲート     | `/`・`/api/health` とも **302 → winter-lake-f4c9.cloudflareaccess.com**。偽装ヘッダでも本体非表示（Playwrightで確認） |
| D1 Seed          | projects 1 / elements 22 / events 20 / snapshots 10 / app_users 2（admin 1・user 1）                                  |
| メール一致       | Accessグループの2名と `app_users` の2名が**完全一致**                                                                 |
| Secrets          | `ADMIN_EMAIL` / `USER_EMAIL` 設定済み（値は非表示）                                                                   |
| 未確認           | **実Accessログイン（OTP）後の画面操作**。手動で2名がログインして確認する必要がある                                    |
| 本番             | `evm.mirai-dx-platform.com` は D25 第1段階が使用中（旧MVPの本番化は対象外）                                           |
| CI               | `.github/workflows/ci.yml`（#14）。必須チェック `verify` が PR ごとに実行される                                       |

証拠: `docs/evidence/preview/access-login.png`（Accessログイン画面）

## 1. 環境

| 環境       | 用途        | 基盤                                                                 | DB                          | 公開範囲                                      |
| ---------- | ----------- | -------------------------------------------------------------------- | --------------------------- | --------------------------------------------- |
| local      | 開発・検証  | Node 22 + Hono                                                       | PostgreSQL 16（`dtcp_mvp`） | 127.0.0.1 のみ                                |
| staging    | MVP/Staging | Cloudflare Workers + Assets                                          | D1（`dtcp-5d-evm-preview`） | `evm-stg.mirai-dx-platform.com`（Access 2名） |
| production | 対象外      | D25 第1段階（Worker `dtcp-d25`）が `evm` を使用。旧MVPは本番化しない | -                           | -                                             |

本番正式環境・本番DNSの変更・課金プラン変更は行わない。旧MVPは Staging（`evm-stg`）のみ。`evm` は D25 が使用中で、その変更は別の承認PRで扱う。

## 2. Staging配備手順（DEPLOY許可後）

前提: `wrangler` が対象アカウントにログイン済み。リポジトリ直下の `wrangler.jsonc`（`routes` / `workers_dev:false` / `preview_urls:false` / `AUTH_MODE=access` / `ACCESS_TEAM_DOMAIN`）を使う。`docs/wrangler.example.jsonc` は雛形で、そのまま上書きしない。

```bash
# 1) D1 は作成済み。未適用のMigrationだけ確認
wrangler d1 execute dtcp-5d-evm-preview --remote --file=db/migrations/002_app_users.sql

# 2) Secrets を配備の前に設定（値はstdinで渡し、引数・ログに残さない）
#    ACCESS_AUD は Access アプリの Application Audience タグ。未設定のまま配備すると fail closed で全APIが 401
printf '%s' "$ACCESS_AUD" | wrangler secret put ACCESS_AUD
printf '%s' "$ADMIN_EMAIL" | wrangler secret put ADMIN_EMAIL
printf '%s' "$USER_EMAIL" | wrangler secret put USER_EMAIL
# ローカル用のパスワードはPreviewでは不要（AUTH_MODE=access）

# 3) ビルドと配備
pnpm build
wrangler deploy

# 4) Accessグループ 5D EVM Users とアプリ1件を作成（作成済み。再作成は不要）
#    - 5D EVM (MVP/Staging): evm-stg.mirai-dx-platform.com
#    - 本番 evm は D25 が使用中のため対象外
#    - policy: include = ADMIN_EMAIL, USER_EMAIL
#    - IdP: One-time PIN / session 24h / auto_redirect
#    - workers_dev は無効のまま

# 5) Accessで管理者ログイン → Seed
curl -s -c /tmp/dtcp.access.cookie "https://evm-stg.mirai-dx-platform.com/api/me"
curl -s -b /tmp/dtcp.access.cookie -H 'content-type: application/json' \
  -d '{}' "https://evm-stg.mirai-dx-platform.com/api/admin/seed"
```

AccessのCookieはブラウザのAccessセッションから取得するか、手動でSeedを実行する。`/api/admin/seed` は管理者ロールのみ。

## 3. wrangler 設定の要点

- `main`: `dist/worker.js`（esbuild）
- `assets.directory`: `dist/client`、`binding: ASSETS`、`not_found_handling: single-page-application`
- `assets.run_worker_first`: `["/api/*"]`
- `d1_databases`: `binding: DB`、`database_name: dtcp-5d-evm-preview`、`database_id: 4eeefc37-…`
- `workers_dev: false`
- `routes`: `evm-stg.mirai-dx-platform.com`（`custom_domain: true`）
- `vars`: `APP_ENV=preview`、`DEMO_MODE=1`、`AUTH_MODE=access`、`ACCESS_TEAM_DOMAIN`
- Secrets: `ADMIN_EMAIL`、`USER_EMAIL`、`ACCESS_AUD`（実値はリポジトリに置かない）
- `observability.enabled: true`

## 4. 検証項目（Preview / Access）

1. `https://evm-stg…` がAccessのログインへリダイレクトする
2. `<ADMIN_EMAIL>` でログイン → `/api/me` が `role=admin`
3. `<USER_EMAIL>` でログイン → `/api/me` が `role=user`
4. 利用者: ダッシュボード閲覧・完了確定の起票ができる。承認/原価/監査/再ベースラインは403、UIにも管理ナビが出ない
5. 管理者: 承認/原価/監査/再ベースラインができる
6. 完了確定 → 承認 → EV更新 → **再読込後も保持**
7. `workers.dev` が無効で、Accessを迂回できない
8. `/api/health` が200、D1のRead/Write、Runtimeログに秘密情報なし
9. 配備ID・URL・commit SHA・確認日時を記録

## 5. ロールバック

- Worker: `wrangler deployments list` → `wrangler rollback <id>`（現行の旧版は `4a9d9704-92f4-4526-91db-5786dabf8add`）。コードの revert と再ビルドだけでは `wrangler.jsonc` が失われ、再配備できない。
- **旧版（JWT を検証しない）へ戻している間は、Access アプリを削除しない**（旧版はヘッダのメールを信用するため、Access を外すと偽装ヘッダで到達できる）。
- カスタムドメイン・Access アプリ・DNS の削除は、Staging を撤去するときだけ行う。順序は「route を外す → Access アプリを削除 → DNS を削除」。
- D1: `app_users` は追加テーブルのため、旧版アプリに戻しても既存データに影響しない。

## 6. 費用・制約

- Workers Free / D1 Free / Access Free（50ユーザーまで）の範囲を想定。新規有料リソース・課金変更は行わない。
- D1は1クエリ・バッチに上限。Seedは50件ずつ。
- Accessモードではアプリのパスワードログインは無効。ローカルのみパスワード。
- ログイン試行制限はパスワードモードのプロセス内メモリ。AccessモードはCloudflare側の認証。
- 自動PreviewスモークはAccessサービストークン設計が必要（Backlog）。

## 7. 既知の制約

- 本番自動配備のCI/CDは未設定（MVPはStagingのみ）。
- 監視はWorkers Logsと `/api/health` のみ。アラート・SLOは未設定。
- バックアップの自動化は未実装（手動export）。
- Access JWT のアプリ側検証（署名・issuer・audience・期限）を実装済み（`src/server/access-jwt.ts`）。`workers_dev:false` と `preview_urls:false` でAccessを経由しない経路を閉じる。再配備の前に Secret `ACCESS_AUD` を設定すること（未設定だと fail closed）。
- 本番 `evm` は D25 が使用中（旧MVPの本番化は対象外）。
