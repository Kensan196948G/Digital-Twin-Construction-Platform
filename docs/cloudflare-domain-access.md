# Cloudflare ドメイン・Access・アカウント設計（提案）

状態: **提案（未承認・未適用）** / 2026-12-06
対象: `mirai-dx-platform.com`（Cloudflare Zone: active / Free Website / APAC）
アカウント: `Kensan1969@gmail.com's Account`（`4f1e888469df7e0b896bb4e211b12633`）

## 1. 実測したCloudflare環境

| 項目              | 実測値                                                                                                                                                           |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ゾーン            | `mirai-dx-platform.com` / status **active** / Free Website                                                                                                       |
| ネームサーバー    | `kareem.ns.cloudflare.com`, `nia.ns.cloudflare.com`                                                                                                              |
| Access組織        | `winter-lake-f4c9.cloudflareaccess.com`（作成済み）                                                                                                              |
| Identity Provider | One-time PIN（`bb570f49-…`）、Cloudflareアカウント（`3db90542-…`）                                                                                               |
| 既存DNS           | 113レコード（`-stg` / `-mvp` / 本番短名の慣例）                                                                                                                  |
| 既存Accessアプリ  | 116件（`agenthub` / `ai-itsm-ops` / `spatial-agent-studio` など）                                                                                                |
| 候補名の空き      | `evm` / `evm-stg` / `evm-mvp` / `evm-preview` / `evm-prod` / `5d-evm` / `5d-evm-stg` / `dtcp-evm` / `pilot-evm` / `construction-evm` は**DNS・Accessとも未使用** |

既存の命名慣例:

- 本番: `<service>.mirai-dx-platform.com`（例: `agenthub`）
- Staging: `<service>-stg.mirai-dx-platform.com`
- MVP: `<service>-mvp.mirai-dx-platform.com`
- Accessアプリ名: `サービス名 (MVP/Staging)` / `サービス名 (Production)`

## 2. サブドメイン候補

| #             | MVP/Staging                                  | 本番初期                                 | 印象                                                       | 備考                                                           |
| ------------- | -------------------------------------------- | ---------------------------------------- | ---------------------------------------------------------- | -------------------------------------------------------------- |
| **1（推奨）** | `evm-stg.mirai-dx-platform.com`              | `evm.mirai-dx-platform.com`              | 短く、既存の `-stg` 慣例に一致                             | 本番は `evm`、検証は `evm-stg`。今回の2環境に過不足なし        |
| 2             | `evm-mvp.mirai-dx-platform.com`              | `evm.mirai-dx-platform.com`              | 既存の `-mvp` 慣例に一致                                   | 「MVP」と「Staging」を将来分ける場合は `-mvp` と `-stg` を併用 |
| 3             | `5d-evm-stg.mirai-dx-platform.com`           | `5d-evm.mirai-dx-platform.com`           | 5Dであることが最も明確                                     | やや長い。`evm` が他用途と衝突する懸念を避けられる             |
| 4             | `dtcp-evm-stg.mirai-dx-platform.com`         | `dtcp-evm.mirai-dx-platform.com`         | プロジェクト名（Digital Twin Construction Platform）を明示 | 長い。社内の略称が定着しているなら可                           |
| 5             | `pilot-evm-stg.mirai-dx-platform.com`        | `pilot-evm.mirai-dx-platform.com`        | パイロット現場限定の意味                                   | 全社展開時に名前の変更が必要                                   |
| 6             | `construction-evm-stg.mirai-dx-platform.com` | `construction-evm.mirai-dx-platform.com` | 建設EVMであることが明確                                    | 長い。複数プロダクトで `construction` を共有する場合に可       |

**PRプレビュー**: `pr-<number>.evm-stg.mirai-dx-platform.com` はAccessのワイルドカード設計が必要になるため、MVPでは**1つのStagingホスト**に絞る。PRごとの確認は Workers のプレビューURL（Access対象外）ではなく、Stagingへ都度デプロイして確認する。

## 3. 記載式（notation）

```text
https://<service>-<env>.mirai-dx-platform.com
  env: stg | mvp | pr-<number> | （省略 = production）
```

例:

```text
MVP/Staging : https://evm-stg.mirai-dx-platform.com
Production  : https://evm.mirai-dx-platform.com
Access app  : 5D EVM (MVP/Staging) — evm-stg.mirai-dx-platform.com
Access app  : 5D EVM (Production Initial) — evm.mirai-dx-platform.com
Worker route: { "pattern": "evm-stg.mirai-dx-platform.com", "custom_domain": true }
```

## 4. Cloudflare Access設計

- **Accessグループ** `5D EVM Users` を作成し、次の2メールだけを `include` する。
  - `kensan1969@gmail.com`（承認者・管理者）
  - `<EMAIL_2>`（利用者。実アドレスは未提供）
- **Accessアプリ**を環境ごとに作成（Staging / Production Initial）。どちらも上記グループを許可。
- IdPは **One-time PIN** を既定にする（利用者がCloudflareアカウントを持たなくてもよい）。管理者はCloudflare IdPも許可してよい。
- `session_duration: 24h`、`auto_redirect_to_identity: true`、`app_launcher_visible: false`。
- **`workers_dev: false`** にして `*.workers.dev` からの直接アクセスを禁止し、Accessを通るカスタムドメインだけを公開する。
- アプリ側は `Cf-Access-Authenticated-User-Email` を信頼して `app_users` と照合する。`workers.dev` を閉じることでヘッダ偽装の経路をなくす。JWT検証（`Cf-Access-Jwt-Assertion`）はBacklog（本番初期までに追加）。

## 5. アプリ内アカウント・ロール

| メール                 | ロール                    | できること                                                                                           |
| ---------------------- | ------------------------- | ---------------------------------------------------------------------------------------------------- |
| `kensan1969@gmail.com` | `admin`（承認者・管理者） | ダッシュボード、完了確定の承認/却下、原価追加、対策、再ベースライン、監査、Seed                      |
| `<EMAIL_2>`            | `user`（利用者）          | ダッシュボード閲覧、完了確定の起票、自分の起票履歴、承認待ちの閲覧。承認・原価・再ベースラインは不可 |
| それ以外               | （拒否）                  | Accessでブロック。アプリにもユーザーを作らない                                                       |

実装:

- `app_users(email TEXT PRIMARY KEY, role TEXT, display_name TEXT, is_active INTEGER, created_at TEXT)` を追加（Migration 002、追加型）。
- `AUTH_MODE=access` のときはAccessヘッダのメールでユーザーを引く。`AUTH_MODE=password`（ローカル）は現行の単一パスワードを維持し、管理者として扱う。
- `requireAdmin` を承認/却下・原価・対策・再ベースライン・Seedに適用。`user` は403。
- `GET /api/me` に `email` と `role` を追加。UIはロールバッジを表示し、`user` には管理者操作を出さない。
- テスト: `admin` 200 / `user` 403 のロールマトリクス、Accessヘッダのマッピング、未登録メールの拒否。

## 6. 実装・適用手順（DEPLOY許可後）

1. `app_users` Migrationとロール認可を実装（**別Approval PR**。認可モデル変更のため）。
2. `wrangler.jsonc` に `routes`（custom_domain）と `workers_dev: false` を追加。
3. D1にユーザー2名を投入（メールは環境変数/Secretで渡す）。
4. Accessグループ `5D EVM Users` とアプリ2件を作成（API）。
5. Workerをデプロイし、DNS/SSLの発行を確認。
6. Access経由で2名だけがログインできること、`user` が承認できないことをE2Eで確認。
7. `scripts/preview-smoke.mjs` にAccessヘッダ/ロールの確認を追加。

## 7. 承認・リスク

- カスタムドメイン・公開DNSの変更、および認証・認可モデルの変更は、グローバルポリシー上 **高リスク変更**。専用の **Approval PR** に分離し、ユーザーの明示的なY/N承認を得る。
- 現在のPR #1（単一パスワードMVP）は、この変更とは分けて扱う。
- ロールバック: Workerのrouteを外し、Accessアプリを削除。DNSレコードを削除。`app_users` は追加テーブルのため、アプリを旧版に戻しても既存データに影響しない。
- 残リスク: Accessヘッダの信頼（`workers_dev:false` で緩和）、JWT検証はBacklog、メール変更時のグループ更新運用。

## 8. 未確定事項

- **`<EMAIL_2>` の実メールアドレス**（Accessポリシーと `app_users` に必要）
- サブドメインの選択（推奨: `evm-stg` + `evm`）
- ハーネスの **DEPLOY=critical** の解除（未反映のため、カスタムドメイン・Worker配備はまだ実行できない）
- 本番初期環境をいつ作成するか（Staging確認後）
