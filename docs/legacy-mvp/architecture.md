> [!NOTE]
> **旧MVP（サーバ構成）の文書です。** 2026-12-07 の仕様変更で正本は [docs/spec/](../spec/README.md)（Drawing-to-5D V1.0）に移行しました。本書は第2段階（社内サーバ版）の参考資料として残します。

# アーキテクチャ

**実装状況（2026-12-06）**: UI・API・DB・計算エンジン・Seed・E2Eを実装済み。ローカルE2E 25ステップ合格。Cloudflare Preview配備はハーネスのDEPLOYポリシーでブロック中（`docs/deployment.md` §0）。

## 1. 全体像

```
┌────────────┐      HTTPS       ┌──────────────────────────────┐
│  Browser   │ ───────────────► │ Cloudflare Workers (preview) │
│ React SPA  │                  │  Hono API + static assets     │
└────────────┘                  │        │                      │
                                │        └── D1 (SQLite)        │
                                └──────────────────────────────┘
                                           ▲ same API/SQL
┌────────────┐      HTTP        ┌──────────┴───────────────────┐
│  Browser   │ ───────────────► │ Node + Hono (local)          │
│ Vite/SPA   │                  │  @hono/node-server            │
└────────────┘                  │        │                      │
                                │        └── PostgreSQL 16      │
                                └──────────────────────────────┘
```

- **UI**: React 19 + Vite。ビルド成果物を Workers Assets（Preview）または Node の `serveStatic`（ローカル）で配信。
- **API**: Hono。`src/server/app.ts` がルーティング、認証、入力検証、集計の組み立てを担当。
- **ドメイン**: `src/server/domain/evm.ts` の純粋関数。DBやHTTPに依存しない。
- **永続化**: `src/server/repo.ts` が SQL を発行。`src/server/store/*` が PostgreSQL / D1 / SQLite（テスト）の差分を吸収。
- **設計**: OpenDesign `tech-utility` direction と anti-slop lint。`docs/design/ui-mockup.html`。

## 2. 計算パイプライン

```
loadEvaluationContext(project, asOf)
  ├─ active baseline + baseline_months → PV（月内日割り）
  ├─ budget_items + bim_elements + element_budget_links
  ├─ ev_rules（工種×有効日で最新版）
  ├─ progress_events（approved かつ occurred_on <= asOf）
  ├─ cost_records（period <= asOf の月）
  ├─ project_thresholds
  └─ metric_snapshots（asOf より前の履歴）
        │
        ▼
evaluate(ctx)
  ├─ 部材別 progress% → EV（0/100, 50/50, quantity, milestone）
  ├─ 非部材予算 = 時間按分
  ├─ AC = 実績 + 労務推定 + コミット×出来高比率
  ├─ CPI/SPI/CV/SV/EAC 3シナリオ/VAC/TCPI
  ├─ 判定（action / watch / normal）＋ 継続日数 + データ品質
  └─ 工種別集計・紐づけ率
        │
        ▼
buildDashboard → DTO → JSON（保存は metric_snapshots にupsert）
```

判定ルール:

- **要対策**: CPI < 0.90、SPI < 0.90、または標準EAC > BAC × 1.05
- **要注意**: 上記未満かつ CPI/SPI < 0.95 が `warn_days`（既定14日）以上継続
- **計画どおり**: それ以外。0.95未満でも14日未満なら「暫定」として理由に表示

## 3. 認証・セキュリティ

- **accessモード（Staging/本番初期）**: Cloudflare Accessが許可したメールだけを通し、`Cf-Access-Jwt-Assertion` の JWT（署名・iss・aud・期限を検証）の email を `app_users`（admin/user）と照合する。`workers_dev: false` で `*.workers.dev` を閉じ、Access経由のカスタムドメインだけを公開する。
- **passwordモード（ローカル）**: 単一利用者。`APP_PASSWORD_SHA256`（64桁hex）と入力のSHA-256を定時間比較し、HMAC署名Cookieを発行する。
- 管理操作（承認/却下・原価・対策・再ベースライン・監査・Seed）は `requireAdmin` で保護。利用者は403。
- `Origin` が同一でない書き込みは403。パスワードのログイン試行は5回/5分に制限（ローカルのみ）。
- 設定が欠けている場合は fail closed（accessモードはメール未設定、passwordモードはハッシュ/Secret未設定で503）。
- CSP等は `src/client/public/_headers`（Workers Assets）で付与。APIは `X-Content-Type-Options` 等を付与。
- 秘密は環境変数 / `wrangler secret` のみ。`.env` はGit管理外。実メールアドレスは `ADMIN_EMAIL` / `USER_EMAIL`（Secret）で扱い、リポジトリに保存しない。

## 4. ADR

### ADR-0001: PreviewをCloudflare Workers + D1、ローカルをPostgreSQLとする

- **決定**: API/UIをTypeScriptで実装し、Cloudflare Workersで配備する。ローカル検証はPostgreSQL、PreviewはD1を使う。
- **理由**: 構想書の技術選定は「叩き台」で承認済み実装がない。MVPの最重要条件は「Cloudflare Preview上で主要価値を実際に操作できること」。FastAPIはWorkersで動作せず、ローカルPostgreSQLをインターネットへ公開する選択はセキュリティ上不可。CloudflareネイティブのWorkers + D1なら、追加費用・新規外部サービス・ネットワーク公開なしで、実DB書き込みのあるPreviewを提供できる。
- **影響**: 構想書の「Python FastAPI」からTypeScriptへ変更。DBは本番想定のNeon PostgreSQLではなくPreviewはD1。SQLは共通部分に限定し、PostgreSQL/SQLiteの両方で統合テストする。本番移行時にNeon PostgreSQLへ切り替える場合は、`Db` アダプタの追加で対応可能。
- **復旧**: ローカルはPostgreSQLのみで完結。Previewは `wrangler rollback` で前版に戻せる。

### ADR-0002: 単一の移植可能SQLスキーマ

- **決定**: 型を TEXT / INTEGER に限定し、日付は ISO-8601 文字列、金額は円の整数、比率は x1000 で保存する。`?` プレースホルダを PostgreSQL では `$n` に変換する。
- **理由**: スキーマ・SQLの二重管理によるドリフトを避け、同じ統合テストを両DBで実行するため。
- **制約**: DB固有の型・関数（JSONB、`date_trunc`、window関数など）は使わない。集計はアプリ側で行う。データ量が増えた場合はDWH/集計ビューをBacklogとする。

### ADR-0003: 判定は「閾値＋継続日数」で行い、履歴をスナップショットで保持する

- **決定**: 判定は現在値と閾値だけでなく、`metric_snapshots` の履歴から0.95未満の継続日数を数えて「要注意」を判定する。再計算のたびに当日スナップショットをupsertする。
- **理由**: 構想書 08章の「2週連続」を単発の値で誤判定しないため。履歴はEACや傾向の説明にも使う。
- **制約**: 日次バッチは未実装。再計算は手動または承認・原価追加時。スナップショットは承認時に当日分を上書きする。

### ADR-0004: 二者確認はロールラベルで表現する（MVP）

- **決定**: 起票は `site-staff`、承認は `owner` として監査ログに記録する。認証は単一利用者。
- **理由**: MVPの利用者は1名。承認フローと監査証跡の価値は保ちつつ、Entra ID・ロール管理を実装しない。
- **制約**: 実際の権限分離ではない。Staging/本番初期は ADR-0005 のCloudflare Access + `app_users` ロールで置き換える。将来はEntra ID + 組織ロール（現場/支店/全社）が必要（Backlog）。

### ADR-0005: Cloudflare Access + アプリ内ロール（admin/user）

- **決定**: Staging/本番初期はCloudflare Accessで2メールのみ許可し、アプリ側の `app_users` で `admin` / `user` を判定する。`workers_dev: false` とし、Access経由のカスタムドメインだけを公開する。
- **理由**: 利用者は2名（利用者・承認者/管理者）に限定する要件。Accessで外側を絞り、アプリはロールで操作権限を分ける。パスワード共有をなくし、退職・変更時はAccessポリシーと `app_users` で管理できる。
- **制約**: Access の JWT を検証する（`workers_dev:false`・`preview_urls:false` でAccessを経由しない経路も閉じる）。メール変更はAccessグループとSecretの更新が必要。ローカルはpasswordモードを維持。

## 5. 既知の制約

- D1とPostgreSQLで `ON CONFLICT` や部分インデックスは共通だが、DDLの拡張（拡張機能・トリガー）は使えない。
- WorkersのD1は1クエリあたりのサイズ・バッチ数に上限がある。Seedは50件ずつバッチ。
- 監査ログはアプリから追記のみだが、DB権限による改ざん防止は未実装。
- ログイン試行制限はプロセス内メモリのため、Workersのスケールで厳密ではない。
