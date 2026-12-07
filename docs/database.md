# データベース

## 1. 方針

- PostgreSQL（ローカル検証）と D1/SQLite（Cloudflare Preview）で **同じスキーマ・同じSQL** を使う。
- 型は `TEXT` / `INTEGER` のみ。日付は `YYYY-MM-DD`、時刻は ISO-8601、金額は円の整数、比率は x1000。
- Migrationは `db/migrations/*.sql` を名前順に適用し、`schema_migrations` に記録する。再実行時は適用済みをスキップ。
- DDLは `CREATE ... IF NOT EXISTS` で冪等。破壊的変更（DROP/TRUNCATE/列削除）はMVPでは行わない。

## 2. テーブル

| テーブル               | 役割               | 主な列                                                          |
| ---------------------- | ------------------ | --------------------------------------------------------------- |
| `projects`             | 現場               | `bac`, `planned_months`, `start_date`, `as_of_date`             |
| `baseline_versions`    | ベースライン版     | `version_no`, `is_active`（有効版は1つ）                        |
| `baseline_months`      | 月次PV             | `month_index`, `pv_amount`                                      |
| `budget_items`         | 実行予算           | `work_type`, `account`, `amount`, `is_non_element`              |
| `bim_elements`         | BIM部材            | `ifc_guid`, `quantity`, `unit`, `work_type`                     |
| `element_budget_links` | 部材↔予算の按分    | `allocation_pct`（予算項目ごとに合計100%）                      |
| `ev_rules`             | 工種別EV計上ルール | `rule_type`, `rule_version`, `effective_from`                   |
| `progress_events`      | 完了確定           | `event_type`, `quantity`, `status`（pending/approved/rejected） |
| `cost_records`         | 原価               | `kind`（actual/commit/labor）, `period`（YYYY-MM）              |
| `metric_snapshots`     | 日次指標           | PV/EV/AC, CPI/SPI, EAC3, TCPI, 判定, 継続日数                   |
| `corrective_actions`   | 対策記録           | 原因・対策・責任者・期限・決定                                  |
| `project_thresholds`   | 判定閾値           | warn/action/EAC超過/継続日数                                    |
| `audit_log`            | 監査証跡           | entity, action, actor, detail（追記のみ）                       |
| `app_users`            | Accessユーザー     | email, role（admin/user）, is_active。Migration 002             |
| `schema_migrations`    | Migration履歴      | version, applied_at                                             |

関係:
`projects 1─N baseline_versions 1─N baseline_months` /
`projects 1─N budget_items 1─N element_budget_links N─1 bim_elements` /
`projects 1─N progress_events N─1 bim_elements` /
`projects 1─N cost_records` / `projects 1─N metric_snapshots` /
`projects 1─N corrective_actions` / `projects 1─1 project_thresholds`

## 3. Migration

```bash
export DATABASE_URL='postgresql:///dtcp_mvp?host=/var/run/postgresql'
pnpm db:migrate
```

- 適用済みの環境で再実行すると `skip` と表示され、二重適用しない。
- ローカル/CIのテストDBは、テストヘルパーが `DROP SCHEMA public CASCADE; CREATE SCHEMA public;` してから適用する。**DB名が `dtcp_test` で始まる場合のみ**実行するガードがある。
- `002_app_users.sql`: Accessのメールとアプリ内ロールの対応。追加型。既存プロジェクトがある場合も `seedDemo` が `app_users` をupsertする。
- Cloudflare D1:
  ```bash
  wrangler d1 execute dtcp-5d-evm-preview --remote --file=db/migrations/001_initial.sql
  ```
  D1側の `schema_migrations` 記録は `wrangler d1 execute ... --command "INSERT ..."` で行う（deployment.md）。

## 4. Seed（架空データ）

```bash
pnpm db:seed              # 既存ならスキップ
ALLOW_DEMO_RESET=1 pnpm db:seed -- --reset
```

- 現場1件（BAC 10億、工期12ヶ月、2026-04-01開始、2026-09-30時点）。
- 予算8項目（部材紐づけ9億 = 90%、非部材1億）、部材22、EVルール6工種。
- 完了イベント18件（承認済み）+ 2件（承認待ち）。
- 原価: 実績5.4億 + 労務0.6億 + コミット1.0億（出来高相当分のみ補正）。
- 週次スナップショット9件 + 当日1件を、**同じ計算エンジン**で生成。履歴と現在値が一致する。
- 既定期間の指標: PV 7.50億 / EV 5.99億 / AC 6.62億 / CPI 0.906 / SPI 0.799 / 標準EAC 11.04億 / 判定「要対策」。

**実データではない。** SeedのIDは固定で、再実行しても重複しない。

## 5. バックアップ・復旧

- ローカル: `pg_dump -d dtcp_mvp -Fc -f dtcp_mvp.dump` → `pg_restore -d dtcp_mvp_restore dtcp_mvp.dump`。リストアは新しいDBに対して行う。
- D1: `wrangler d1 export dtcp-5d-evm-preview --remote --output dtcp-d1.sql`。復旧は新しいD1に schema + data を投入。
- 破壊的リセットは `--reset`（`ALLOW_DEMO_RESET=1` 必須、デモプロジェクト行のみ削除）。
- ロールバック: Migrationは追加型のみ。アプリは `wrangler rollback` / 直前のcommitで戻す。

## 6. 既知の制約

- 監査ログはアプリからの追記のみ。DBユーザー権限による改ざん防止・WORMは未実装。
- 日次パーティション、保持期間ポリシー、PIIマスキングは未実装。
- 金額は整数円。小数・多通貨は対象外。
- 部材分割・統合時のEV引継ぎ（構想書 06章）はBacklog。
