# 5D EVM サーバ版 本番環境（設計・手順・受入・運用）

状態: **設計のみ（2026-12-07）**。Cloudflare への配備・API 変更・`git push` は行っていません。実施は本番変更の承認（Approval PR の Y 承認）後です。

対象: Hono + Cloudflare Workers + D1 で動く **サーバ版 5D EVM**（旧 MVP 系）の本番環境。

対象外: Drawing-to-5D（D25）第 1 段階の単一 HTML、および `evm.mirai-dx-platform.com`（D25 が使用中）。

> 既存の `docs/deployment.md` / `docs/cloudflare-domain-access.md` は **Staging 時点の記録**です。本番については `docs/production/` が正本です。本ディレクトリの追加に伴い既存ファイルは編集していません（更新は別 PR）。

---

## 1. 目的

サーバ版 5D EVM を、次の条件を満たす形で本番に建てます。

- **再現できる**: 誰が作業しても同じ順序・同じ設定・同じ確認で構築できる（手順書 + 設定テンプレート + スクリプト）。
- **説明できる**: 配備した版数・コミット・設定・受入結果が証跡として残る。
- **戻せる**: Worker のロールバックと D1 の復旧手段が用意され、訓練できる。
- **壊さない**: 既存の Staging（`evm-stg`）と D25 本番（`evm`）に影響を与えない。

今回は上記を支える文書・テンプレート・スクリプトの作成までです。配備そのものは行いません。

---

## 2. 環境一覧

| 環境           | 用途                    | Worker                | D1                    | URL                                     | 認証                               | 状態                       |
| -------------- | ----------------------- | --------------------- | --------------------- | --------------------------------------- | ---------------------------------- | -------------------------- |
| local          | 開発・単体/結合試験     | Node 22 + Hono        | PostgreSQL 16         | `http://127.0.0.1:8787`                 | パスワード（`AUTH_MODE=password`） | 稼働中                     |
| staging        | 結合確認・受入予行      | `dtcp-5d-evm-preview` | `dtcp-5d-evm-preview` | `https://evm-stg.mirai-dx-platform.com` | Access + `app_users`（2 名）       | 稼働中（**触らない**）     |
| production     | 本番（本設計の対象）    | `dtcp-5d-evm-prod`    | `dtcp-5d-evm-prod`    | `https://evm-app.mirai-dx-platform.com` | Access + `app_users`（2 名）       | **未構築**（承認後に構築） |
| d25-production | Drawing-to-5D 第 1 段階 | `dtcp-d25`            | なし（端末内保存）    | `https://evm.mirai-dx-platform.com`     | Access（別アプリ #29）             | 稼働中（**触らない**）     |

補足:

- Cloudflare Zone は `mirai-dx-platform.com`（既存・active）、Access 組織は `winter-lake-f4c9.cloudflareaccess.com`（既存）を再利用します。
- Access グループ **`5D EVM Users`**（既存・2 名）を本番でも再利用します。グループのメンバー変更は **Staging にも影響**します。
- 本番の D1 は Staging と共有しません。Migration・Seed・障害の影響を分離するためです。

---

## 3. 決定事項（ADR）

### ADR-PROD-001: 本番ホストに `evm-app.mirai-dx-platform.com` を採用する

- **背景**: `evm` は D25 第 1 段階が使用中（承認 PR #21 / #29）。`evm-stg` は Staging。命名慣例は `<service>.mirai-dx-platform.com` / `<service>-<env>.mirai-dx-platform.com`。
- **決定**: サーバ版の本番は `evm-app.mirai-dx-platform.com` とする。`-app` は「アプリ本体（サーバ版）」の意味。
- **影響**: 本番用の Access アプリと custom domain を新規に作る。既存 DNS・Access アプリには触れない。利用者には新 URL の周知が必要。
- **代替案**: `evm`（D25 使用中で変更には別承認が必要）は却下、`evm-mvp`（実態が MVP でなくなる）は却下、`5d-evm`（命名慣例と不一致）は却下。

### ADR-PROD-002: Worker と D1 を Staging から分離する

- **背景**: Staging は `dtcp-5d-evm-preview` / `dtcp-5d-evm-preview` で稼働中。
- **決定**: 本番は `dtcp-5d-evm-prod` / `dtcp-5d-evm-prod` を新規に作る。
- **影響**: 環境が 2 系統になる。D1 の DB 数上限（Free は 10）に注意。Migration と Seed は環境ごとに実行する。
- **代替案**: Staging の D1 を共有する案は、データ混在と Migration 競合のため却下。

### ADR-PROD-003: 設定は `deploy/prod/config.prod.json` のテンプレートとし、配備時に解決する

- **背景**: ルートの `wrangler.jsonc` は Staging 用（`evm-stg`）。`wrangler deploy` は `--config` を省略するとルート設定を使うため、誤って Staging を上書きする危険がある。
- **決定**: 本番設定は `deploy/prod/config.prod.json` に置く。環境固有の `database_id` は `<D1_DATABASE_ID>` のプレースホルダとし、配備時に `.wrangler/prod/config.prod.resolved.json`（git 管理外）へ解決する。
- **影響**: `wrangler` の全コマンドで `--config` の明示が必要。設定内の `main` / `assets` / `migrations_dir` は **設定ファイルからの相対パス**（`../../`）になる。
- **代替案**: ルート設定に `env.production` を追加する案は、Staging 設定の変更と `--env` 運用が必要になりリスクが増えるため却下。

### ADR-PROD-004: 秘密情報は Secrets、版数は vars で注入する

- **決定**:
  - Secrets: `ADMIN_EMAIL` / `USER_EMAIL` / `ACCESS_AUD` / `ACCESS_TEAM_DOMAIN`。
  - 任意 Secret: `ACCESS_SERVICE_TOKEN_IDS`（自動スモーク用。配備するコミットが対応している場合のみ）。
  - vars（設定ファイル）: `APP_ENV=production` / `AUTH_MODE=access` / `DEMO_MODE=1`。
  - vars（配備時 `--var`）: `APP_VERSION` / `APP_COMMIT`。
- **理由**: メールアドレスは個人情報、AUD / team domain は認証設定であり、リポジトリに固定しない。版数・コミットは証跡用で秘密度が低い。
- **影響**: `ACCESS_AUD` などの Secret が未設定の状態では **fail closed**（全 API が 401）になる。順序は「Access アプリ作成 → AUD 取得 → Secret 設定 → 配備」。
- **代替案**: `ACCESS_AUD` を vars に置く案は、環境ごとの差分がコミットに混入するため却下。

### ADR-PROD-005: Access グループ `5D EVM Users` を再利用し、本番用アプリを新設する

- **決定**: グループ `5D EVM Users`（2 名）をそのまま使い、`evm-app.mirai-dx-platform.com` を保護する **新しい** Access アプリ `5D EVM (Production)` を作る。ポリシーは `allow` + グループ参照。
- **理由**: メンバー管理を一元化しつつ、Staging のアプリ・ポリシーとは独立させる。
- **影響**: グループのメンバー変更は Staging にも波及する（変更手順に「Staging 影響確認」を含める）。任意で Service Auth ポリシーを追加できるが、そのトークンは自動化専用とする。
- **代替案**: 本番専用グループの新設は、2 名の二重管理になるため却下。

### ADR-PROD-006: 本番も `DEMO_MODE=1`（架空デモデータ）で受入する

- **決定**: 本番の vars は `DEMO_MODE=1`。受入は Seed の架空デモデータで行う。
- **理由**: `/api/admin/seed` は `DEMO_MODE=1` が前提。再現可能な受入には固定 ID のデモデータが適する。
- **影響**: デモバナーが表示され、Seed が可能。実データ投入と `DEMO_MODE=0` は非スコープ（別設計・別承認）。
- **リスク**: 「本番」と称して架空データを表示するため、対外説明ではデモであることを明記する。

### ADR-PROD-007: D1 Migration は `wrangler d1 migrations apply` に統一する

- **決定**: `db/migrations/*.sql` を `wrangler d1 migrations apply ... --remote` で適用し、適用履歴は D1 の `d1_migrations` に残す。
- **理由**: 適用済みの追跡と冪等性。手動の `d1 execute --file` は部分適用のリスクがある。
- **影響**: ローカル Node の `schema_migrations` とは別系統になる（本番 D1 の `schema_migrations` は空のまま）。復旧時のみ `d1 execute --file` を使う。
- **代替案**: Staging と同じ手動適用は、履歴が残らず再現性が低いため却下。

### ADR-PROD-008: 本番配備は手動スクリプトとし、CI/CD からの自動配備はしない

- **決定**: `scripts/deploy-prod.sh` を作業者が実行する。`.github/workflows` からの本番配備は行わない。
- **理由**: 承認・証跡・初回配備の確認を人間が行う。本番 Cloudflare の資格情報を CI に置かない。
- **影響**: 作業者依存になるため、手順書・スクリプト・受入チェックリストで再現性を担保する。自動化は別 ADR。

### ADR-PROD-009: 監視は最小構成（`/api/health` + Workers Logs + 任意の外部 Uptime）から始める

- **決定**: 死活は `/api/health`、ログは Workers Logs、外形は任意の外部 Uptime。アラート閾値はデモ値として文書に置く。
- **理由**: 利用者 2 名・デモデータの段階では過剰な監視は不要。まず「異常に気づける」状態を作る。
- **影響**: SLO は仮。24/7 監視・有料監視・自動修復は非スコープ。

---

## 4. スコープ

- 本番 Worker / D1 / custom domain / Access アプリ・ポリシーの構築手順
- Secrets / vars の設定と確認
- Migration / Seed / スモークの手順と期待値
- ロールバック、バックアップ（D1 export と Time Travel）、インシデント初動、鍵ローテーション
- 受入（Go/No-Go）チェックリストと証跡の残し方
- 設定テンプレートと配備・スモークスクリプト

## 5. 非スコープ

- 実データの移行、`DEMO_MODE=0` での運用
- Entra ID SSO、MFA、多要素認証の追加
- 複数現場・支店/全社の 3 階層集約
- Teams/メール通知、夜間バッチ、WORM 監査
- 本番 CI/CD（自動配備）、Blue/Green、カナリアリリース
- Cloudflare の有料プラン変更、SLA、24/7 運用
- `evm.mirai-dx-platform.com`（D25）と Staging の変更
- 性能チューニング、負荷試験、多言語対応

---

## 6. 成果物

| ファイル                        | 役割                                                                       |
| ------------------------------- | -------------------------------------------------------------------------- |
| `docs/production/README.md`     | 本書。目的・環境・ADR・スコープ                                            |
| `docs/production/deployment.md` | 順序付きの配備手順、ロールバック、禁止事項                                 |
| `docs/production/operations.md` | 監視・アラート・バックアップ・復旧・インシデント・鍵ローテーション・コスト |
| `docs/production/acceptance.md` | Go/No-Go チェックリストと受入試験の手順                                    |
| `deploy/prod/config.prod.json`  | Worker 設定テンプレート（`database_id` はプレースホルダ、秘密値なし）      |
| `scripts/deploy-prod.sh`        | 設定解決 → 検査 → ビルド → `wrangler deploy` → スモーク                    |
| `scripts/smoke-prod.mjs`        | 本番スモーク（未認証 302 / サービストークン認証時の API・UI、JSON サマリ） |

---

## 7. 承認と実施順序

1. **承認**: 本設計のレビューと、本番変更の Approval PR（Y 承認）を取得する。承認には次を記載する: Worker / D1 / hostname / Access アプリ / Secrets（名前のみ）/ ロールバック方針。
2. **事前確認**: `docs/production/deployment.md` §1（既存環境のベースライン、ホストの空き、D1・Access の状態）。
3. **構築**: 同 §2〜§9（D1 → Migration → Access → Secrets → 配備 → Seed → スモーク）。
4. **受入**: `docs/production/acceptance.md` の Must をすべて Go にする。未実施は No-Go。
5. **運用開始**: `docs/production/operations.md` の監視・バックアップ・アラートを有効化し、当番と連絡先を決める。

役割（実名は運用側で記入）:

| 役割   | 担当                                                      |
| ------ | --------------------------------------------------------- |
| 承認者 | 本番変更の Y 承認を行う人（管理者）                       |
| 作業者 | 手順を実行し証跡を残す人（リリース/プラットフォーム担当） |
| 確認者 | 受入を独立に確認する人（利用者側の管理者）                |

---

## 8. セキュリティとデータの前提

- アクセスできるのは Access グループの **2 名のみ**。アプリ側でも `app_users` と照合し、`admin` / `user` を判定する。
- メールアドレスはヘッダではなく、検証済み Access JWT の `email` を使う。メールヘッダ単独では認証されない。
- `workers_dev: false` / `preview_urls: false`。Access を経由しない経路を閉じる。
- 秘密情報（メール・AUD・team domain・サービストークン）はリポジトリに置かない。ログ・チャット・スクリーンショットにも残さない。
- 本番のデータは **架空のデモデータ**（工事・金額・部材・原価）。実在の取引・個人情報は含めない。
- 自動スモーク用の Access サービストークンは、現行実装では **`admin` 相当**（`ACCESS_SERVICE_TOKEN_IDS` に載せた場合）。監視 SaaS へ渡さず、専用トークンとしてローテーションする。将来は読み取り専用ロールの分離を検討する（非スコープ）。

---

## 9. リスクと対策

| リスク                                       | 影響                                  | 対策                                                              |
| -------------------------------------------- | ------------------------------------- | ----------------------------------------------------------------- |
| Access グループの変更が Staging にも波及する | Staging の利用者が締め出される/増える | 変更手順に Staging の 302 確認を含める。2 名固定を維持            |
| サービストークンが admin 相当になる          | 漏洩時に承認・原価・Seed が可能       | 専用トークン、最小保管、定期ローテーション、監視 SaaS に置かない  |
| D1 のバックアップが手動                      | 障害時に戻せない                      | 日次 export の運用 + Time Travel（Paid 30 日 / Free 7 日）        |
| 監視が最小構成                               | 障害の発見が遅れる                    | 受入後にアラート追加を別 PR で行う。まず `/api/health` の定期確認 |
| `--config` 忘れで Staging を上書き           | 既存環境の破壊                        | スクリプトがルート設定を拒否。手順でも `--config` を必須に        |
| 実データを入れると 2 名体制では不十分        | 権限・監査の不足                      | 実データ投入は別設計（ロール分離・監査・保持期間）                |

---

## 10. 関連ドキュメント

- [本番配備手順](./deployment.md)
- [本番運用](./operations.md)
- [受入（Go/No-Go）](./acceptance.md)
- 既存: [配備・運用（Staging 時点）](../deployment.md) / [ドメイン・Access 設計](../cloudflare-domain-access.md) / [D25 配備](../deployment-d25.md)
- 既存: [API](../api.md) / [データベース](../database.md) / [テスト](../test.md)

## 11. 変更履歴

| 日付       | 内容                                                                   |
| ---------- | ---------------------------------------------------------------------- |
| 2026-12-07 | 初版（設計・手順・受入・運用、テンプレートとスクリプト）。配備は未実施 |
