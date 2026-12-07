# Cloudflare ドメイン・Access・アカウント設計

状態: **Staging適用済み（2026-12-06 / 選択1）**。`evm.mirai-dx-platform.com` は D25 第1段階（承認PR #21）が使用中で、旧MVPの本番化は対象外（本番 `evm` への Access 適用は別の承認PR #29 で扱う）
対象: `mirai-dx-platform.com`（Cloudflare Zone: active / Free Website / APAC）
アカウント: `<CLOUDFLARE_ACCOUNT>`

Stagingの適用結果:

- Worker `dtcp-5d-evm-preview`（version `4a9d9704`）を `evm-stg.mirai-dx-platform.com` に配備済み。
- Accessアプリ `5D EVM (MVP/Staging)`、グループ `5D EVM Users`（2名）、ポリシー `Allow 5D EVM users` を作成済み。
- D1に `001` + `002` とSeed（app_users 2名）を適用済み。
- Accessゲートは `302 → winter-lake-f4c9.cloudflareaccess.com`、偽装ヘッダでは本体非表示を実ブラウザで確認済み。
- 実Accessログイン（OTP）後の画面操作は手動確認待ち。
  実メールアドレスは**リポジトリに保存しない**。Cloudflare Accessと実行環境のSecretで設定する。

## 1. 実測したCloudflare環境

| 項目              | 実測値                                                                                                                            |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| ゾーン            | `mirai-dx-platform.com` / status **active** / Free Website                                                                        |
| ネームサーバー    | `kareem.ns.cloudflare.com`, `nia.ns.cloudflare.com`                                                                               |
| Access組織        | `winter-lake-f4c9.cloudflareaccess.com`（作成済み）                                                                               |
| Identity Provider | One-time PIN（`bb570f49-…`）、Cloudflareアカウント（`3db90542-…`）                                                                |
| 既存DNS           | 113レコード（`-stg` / `-mvp` / 本番短名の慣例）                                                                                   |
| 既存Accessアプリ  | 116件（`agenthub` / `ai-itsm-ops` / `spatial-agent-studio` など）                                                                 |
| 候補名の空き      | 2026-12-06 の実測: `evm` / `evm-stg` / `evm-mvp` / `evm-preview` はDNS・Accessとも**未使用**（その後 `evm` は D25 第1段階が使用） |

既存の命名慣例:

- 本番: `<service>.mirai-dx-platform.com`（例: `agenthub`）
- Staging: `<service>-stg.mirai-dx-platform.com`
- MVP: `<service>-mvp.mirai-dx-platform.com`

## 2. 採用したホスト名

| 環境        | URL                                     | 状態                                                  |
| ----------- | --------------------------------------- | ----------------------------------------------------- |
| MVP/Staging | `https://evm-stg.mirai-dx-platform.com` | 適用済み（Access 保護・2026-12-06）                   |
| 本番        | `https://evm.mirai-dx-platform.com`     | D25 第1段階が使用中（本書の対象外・Accessは別PR #29） |

**記載式**

```text
https://<service>-<env>.mirai-dx-platform.com
  env: stg | mvp | pr-<number> |（省略 = production）

MVP/Staging : https://evm-stg.mirai-dx-platform.com
Production  : https://evm.mirai-dx-platform.com（D25 第1段階が使用中。旧MVPでは使わない）

Access app  : 5D EVM (MVP/Staging) — evm-stg.mirai-dx-platform.com
Worker route: { "pattern": "evm-stg.mirai-dx-platform.com", "custom_domain": true }
```

PRプレビューはワイルドカードAccess設計が必要になるため、MVPではStagingホスト1本に絞る。

## 3. Cloudflare Access設計

- **Accessグループ `5D EVM Users`** を作成し、次の2名だけを `include` する。
  - `<ADMIN_EMAIL>`（承認者・管理者）
  - `<USER_EMAIL>`（利用者）
- 実値はCloudflare Accessのポリシーと、WorkerのSecret `ADMIN_EMAIL` / `USER_EMAIL` に設定する。**リポジトリ・PR・ログには書かない。**
- Accessアプリは Staging（`evm-stg`）に作成済み。本番 `evm`（D25）への適用は本書の対象外で、別の承認PR（#29）で扱う。いずれも上記グループのみ許可。
- IdPは **One-time PIN** を既定（利用者はCloudflareアカウント不要）。管理者はCloudflare IdPも許可してよい。
- `session_duration: 24h`、`auto_redirect_to_identity: true`、`app_launcher_visible: false`。
- **`workers_dev: false`** にして `*.workers.dev` の直接アクセスを禁止し、Accessを通るカスタムドメインだけを公開する。
- アプリは `Cf-Access-Jwt-Assertion`（Access の JWT）を検証し、署名（RS256・team domain の certs）・issuer・audience（`ACCESS_AUD`）・有効期限を確認したうえで、JWT の email を `app_users` と照合する。メールのヘッダ（`Cf-Access-Authenticated-User-Email`）は偽装できるため使わない。`workers_dev:false` と `preview_urls:false` でAccessを経由しない経路も閉じる。`ACCESS_TEAM_DOMAIN` / `ACCESS_AUD` が未設定なら fail closed（JWT 検証が常に失敗し、`401 access_invalid`）。

## 4. アプリ内アカウント・ロール（実装済み）

| メール          | ロール                    | できること                                                                                 |
| --------------- | ------------------------- | ------------------------------------------------------------------------------------------ |
| `<ADMIN_EMAIL>` | `admin`（承認者・管理者） | ダッシュボード、承認/却下、原価追加、対策、再ベースライン、監査、Seed                      |
| `<USER_EMAIL>`  | `user`（利用者）          | ダッシュボード閲覧、完了確定の起票、承認待ちの閲覧。承認・原価・再ベースライン・監査は不可 |
| それ以外        | （拒否）                  | Accessでブロック。アプリにもユーザーを作らない                                             |

実装:

- `db/migrations/002_app_users.sql`: `app_users(email, role, display_name, is_active, created_at)`（追加型）。
- `AUTH_MODE=access`: Access の JWT を検証し、JWT の email を `app_users` と照合（メールのヘッダは使わない）。`AUTH_MODE=password`（ローカル）は現行の単一パスワードを維持し、管理者として扱う。
- `requireAdmin()` を承認/却下・原価・対策・再ベースライン・Seed・監査・スナップショット・基準月・再計算に適用。
- UI: 利用者ロールでは管理ナビ（対策・再ベースライン／監査）を非表示、承認ボタンを「承認は管理者」に置換。管理画面へ直接アクセスすると403相当の画面。
- テスト: JWT 検証（正常・偽装ヘッダ・不正署名・別aud・期限切れ・別issuer）、未登録メール403、利用者403/管理者200のロールマトリクス。旧ヘッダ方式でのブラウザE2E（履歴・JWT方式では使用不可）で利用者・管理者のUIを確認した記録がある。JWT方式の実環境での確認は承認・Secret設定・再配備の後（`docs/evidence/e2e/12〜14`）。

## 5. 実装・適用手順（DEPLOY許可後）

1. `wrangler.jsonc` に `routes`（custom_domain）と `workers_dev: false`、`AUTH_MODE=access` を追加。
2. D1に `002_app_users` を適用（**適用済み**）。`ADMIN_EMAIL` / `USER_EMAIL` / `ACCESS_AUD` をSecretに設定（`ACCESS_AUD` は配備より前。未設定だと fail closed）。
3. Accessグループ `5D EVM Users` と Staging 用のアプリ1件を作成（**作成済み**）。本番 `evm` のアプリは作らない（D25 が使用中）。
4. Workerをデプロイし、DNS/SSLの発行を確認。
5. `/api/admin/seed` でデモデータと2ユーザーを投入。
6. Access経由で2名だけがログインできること、`user` が承認できないことをE2Eで確認。
7. `scripts/preview-smoke.mjs` はAccessモードでは手動ブラウザ確認（OTP）を併用する。自動化する場合はAccessサービストークンとアプリ側のサービスID対応を別途設計する。

## 6. 承認・リスク

- 認証・認可モデルの変更は高リスク変更のため、専用の **Approval PR**（PR #30）に分離する。この PR は DNS・Workers の route を新規に変更しない（`evm-stg` の route は設定済み。`evm` は D25 が使用中で、別の承認PR #29）。
- ロールバック: Worker は `wrangler rollback`（旧版 `4a9d9704-92f4-4526-91db-5786dabf8add`）で戻す。コードの revert だけでは `wrangler.jsonc` が失われ再配備できないため、配備の復旧には使わない。Access アプリの削除と DNS の削除は Staging の撤去時のみ。`app_users` は追加テーブルのため、旧版に戻しても既存データに影響しない。
- 残リスク: メール変更時のグループ更新運用、Accessモードの自動スモーク（Service Token は未作成）。**反映順序**: ① Worker の Secret `ACCESS_AUD`（Access アプリの AUD タグ）を設定 → ② 再配備。①の前に再配備すると fail closed で全リクエストが拒否される。

## 7. 未確定事項

- `<ADMIN_EMAIL>` / `<USER_EMAIL>` の実値をCloudflare AccessとWorker Secretへ設定する作業（リポジトリ外）。
- Staging への再配備（Secret `ACCESS_AUD` の設定 → 再配備）は、本PRの承認後に実施する。
- 本番 `evm` は D25 が使用中のため、旧MVPの本番化は行わない。
