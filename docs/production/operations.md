# 本番運用（`evm-app` / `dtcp-5d-evm-prod`）

対象: サーバ版 5D EVM（Hono + Cloudflare Workers + D1 + Cloudflare Access）の本番運用。

> **数値の扱い**: この文書の SLO・アラート閾値・金額・保持期間・RTO/RPO は、運用を回すための **架空のデモ値** です。実際の合意値ではありません。導入時に見直し、決定した値をここに反映してください。
> Cloudflare の実際の上限・料金は変わります。判断の前に必ず公式の Limits / Pricing を確認してください（本文に「2026-12 時点」とあるものは確認済みの参考値）。

関連: [README](./README.md) / [配備手順](./deployment.md) / [受入](./acceptance.md)

---

## 1. 運用の前提

| 項目   | 内容                                                                        |
| ------ | --------------------------------------------------------------------------- |
| 利用者 | Access グループ `5D EVM Users` の 2 名（admin 1 / user 1）                  |
| データ | 架空のデモデータ（工事・金額・部材・原価）。実データは未投入                |
| 稼働   | Cloudflare Workers + D1（単一リージョン構成。リージョンは Cloudflare 任せ） |
| 配備   | 手動（`scripts/deploy-prod.sh`）。CI/CD からの本番配備はしない              |
| 監視   | `/api/health` + Workers Logs + 任意の外部 Uptime（ADR-PROD-009）            |
| 当番   | 2 名のうち 1 名。24/7 ではない（**デモ運用**）                              |

### 1.1 監視の 3 層（どこまで分かるか）

| 層              | 手段                                | 分かること                                  | 分からないこと                          |
| --------------- | ----------------------------------- | ------------------------------------------- | --------------------------------------- |
| エッジ / Access | 未認証で `https://evm-app…/` を監視 | DNS・TLS・Access・Worker route が生きている | Worker の処理が動くか（本文は見えない） |
| アプリ          | 認証付き `/api/health`              | Worker・D1・設定（`configReady`）・版数     | 画面操作の成功（別途スモーク）          |
| 操作            | スモーク / 受入試験                 | ログイン後の画面・API・権限                 | 継続的な品質（定期実行が必要）          |

> 重要: 未認証の外形監視が `302` を返しても、それは **Access が生きている**ことの証明で、Worker が動いている証明ではありません。Worker と D1 の死活は認証付き `/api/health` で確認します。

---

## 2. 死活監視（`/api/health`）

### 2.1 手動確認（日次）

```bash
# 未認証: Access ログインへ 302 であること
curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' https://evm-app.mirai-dx-platform.com/

# 認証済み: 200 / ok=true / configReady=true / db=ok / appEnv=production
export CF_ACCESS_CLIENT_ID='<CLIENT_ID>'
export CF_ACCESS_CLIENT_SECRET='<CLIENT_SECRET>'
curl -sS https://evm-app.mirai-dx-platform.com/api/health \
  -H "CF-Access-Client-Id: ${CF_ACCESS_CLIENT_ID}" \
  -H "CF-Access-Client-Secret: ${CF_ACCESS_CLIENT_SECRET}" | jq .
```

期待する応答（例）:

```json
{
  "ok": true,
  "appEnv": "production",
  "configReady": true,
  "db": "ok",
  "time": "2026-12-07T12:00:00.000Z",
  "version": "1.0.0",
  "commit": "abc1234"
}
```

見るポイント:

- `ok: false` / HTTP 503 → D1 に到達できていない（`db: error`）。
- `configReady: false` → Secret の欠落・形式不正（`ADMIN_EMAIL` / `USER_EMAIL` / `ACCESS_TEAM_DOMAIN` / `ACCESS_AUD`）。
- `appEnv` が `production` でない → vars の注入漏れ。
- `version` / `commit` が配備記録と違う → 別バージョンが動いている（ロールバックや配備漏れを確認）。

### 2.2 外形監視（任意）

- 未認証で `/` を 5 分間隔で監視し、`302` かつ `Location` が `*.cloudflareaccess.com` であることを条件にする。`200` は「Access が外れた」重大アラート。
- 認証付き `/api/health` を監視する場合、Access サービストークンが必要。**現行実装ではこのトークンは admin 相当**なので、第三者の監視 SaaS に置かず、作業者の端末や自前の cron で実行する（トークンの保管・ローテーションは §7）。
- `/api/health` を未認証で公開する案（Access の bypass）は、版数・DB 状態の露出と引き換えになる。採用する場合は ADR を追加し、承認を得る（現時点では非推奨）。

---

## 3. ログとメトリクス

### 3.1 Workers Logs

- 配備設定で `observability.enabled: true`。Workers Logs は **最大 7 日** 保持（Cloudflare の Workers Logs Limits、2026-12 時点）。
- 見る場所: Cloudflare ダッシュボード → Workers & Pages → `dtcp-5d-evm-prod` → Logs / Observability。Query Builder で `status >= 500`、`level = error` などを絞る。
- リアルタイム確認:

```bash
pnpm exec wrangler tail dtcp-5d-evm-prod \
  --config .wrangler/prod/config.prod.resolved.json \
  --format pretty
# 例: 5xx だけ
pnpm exec wrangler tail dtcp-5d-evm-prod \
  --config .wrangler/prod/config.prod.resolved.json \
  --status error --format pretty
```

- 秘密情報（メール・トークン・Cookie）はログに出さない実装・運用にする。`wrangler tail` の出力を共有するときは、URL とメールをマスクする。

### 3.2 Access ログ

- Zero Trust → Logs → **Access requests**（既定 30 日保持、Cloudflare のログデータセット仕様）。ログイン成功・拒否・ポリシー判定を確認できる。
- 見るポイント: 想定外のメールでのログイン試行、`403` の増加、サービス認証の利用。

### 3.3 メトリクス

| 対象     | 見る値                                         | 場所                                  |
| -------- | ---------------------------------------------- | ------------------------------------- |
| Worker   | リクエスト数、エラー率、CPU 時間、実行時間     | Workers & Pages → Metrics             |
| D1       | 読み書き数、レイテンシ、ストレージ、エラー     | D1 → 対象DB → Metrics                 |
| Access   | 認証成功/失敗、拒否理由                        | Zero Trust → Logs                     |
| デプロイ | Version ID、日時、`APP_VERSION` / `APP_COMMIT` | Workers → Deployments / `/api/health` |

---

## 4. SLO とアラート（デモ値）

### 4.1 SLO（**架空**）

| 指標                 | 目標（架空） | 測り方                                              |
| -------------------- | ------------ | --------------------------------------------------- |
| 可用性               | 99.5% / 月   | 認証付き `/api/health` の成功（5 分間隔の外形監視） |
| `health` の p95      | 500ms 以下   | 外形監視のレイテンシ                                |
| ダッシュボードの p95 | 1,500ms 以下 | スモークの dashboard 取得時間（目安）               |
| 5xx 率               | 1% 未満      | Workers Metrics                                     |
| 受入スモークの成功率 | 100%         | 配備・変更のたびに実行                              |

### 4.2 アラート（**閾値は架空**）

| ID    | 条件                                        | 重大度 | 通知            | 初期対応                                         |
| ----- | ------------------------------------------- | ------ | --------------- | ------------------------------------------------ |
| AL-01 | `/api/health` が 3 回連続失敗（5 分以内）   | P1     | メール/チャット | §6.3「全 API 401/503」→ 直近の配備を確認         |
| AL-02 | 5xx 率が 5% 超（10 分継続）                 | P1     | メール/チャット | `wrangler tail` と直近デプロイ。ロールバック検討 |
| AL-03 | 未認証アクセスが `200` を返した             | P1     | 即時            | Access アプリの存在・適用範囲を確認。公開停止    |
| AL-04 | Access のログイン失敗が 10 件/10 分を超える | P2     | メール          | グループ・IdP・ポリシーを確認                    |
| AL-05 | D1 ストレージが 400MB 超（Free 上限 500MB） | P2     | メール          | データ量・export を確認、不要データの整理        |
| AL-06 | 配備後 10 分経っても `version` が不一致     | P2     | メール          | `--var` とデプロイ対象を確認                     |
| AL-07 | 月額コストが 3,000 円相当を超える（架空）   | P3     | メール          | §8 を確認。有料化は承認必須                      |
| AL-08 | TLS/DNS エラー（522 など）が継続            | P1     | 即時            | custom domain と DNS を確認                      |

通知の実装（いずれも運用開始時に設定する）:

1. Cloudflare ダッシュボード → Notifications（Billing / Usage / アカウント系）。
2. 外形監視サービス（任意）→ メール/チャット。
3. Workers Logs のクエリ結果を定期的に確認する（まずは手動。自動化は別 PR）。
4. 2026-10 以降、Cloudflare の Notifications には SQL API ベースの **Monitors** がある。Workers Logs のエラー率を条件にできるが、本設計では必須としない（導入する場合は ADR）。

---

## 5. バックアップと復旧

### 5.1 方針

| 手段                      | 目的                           | 保持                                               | 備考                               |
| ------------------------- | ------------------------------ | -------------------------------------------------- | ---------------------------------- |
| D1 Time Travel            | 誤操作・障害からの即時復旧     | Paid 30 日 / Free 7 日（2026-12 時点）             | 常時有効・無料。**その場で上書き** |
| D1 export（日次）         | 長期保持・調査・別環境への復元 | 日次 30 日 / 週次 12 週 / 月次 12 か月（**架空**） | 手動または作業者端末の cron        |
| アプリ設定のエクスポート  | 設定の再現                     | 変更のたび                                         | 設定テンプレート＋Secret 名の一覧  |
| 証跡（スモーク/SQL/画面） | 受入・監査                     | リリース単位（**架空**: 2 年）                     | リポジトリ外の証跡置き場           |

> `app_users` にはメールアドレスが入るため、export は **個人情報を含む機密物**として扱う（暗号化・アクセス制限・共有禁止）。

### 5.2 日次 export

```bash
mkdir -p ~/dtcp-backups/prod
STAMP="$(date +%Y%m%d-%H%M)"
OUT="$HOME/dtcp-backups/prod/dtcp-5d-evm-prod-${STAMP}.sql"

pnpm exec wrangler d1 export dtcp-5d-evm-prod --remote --output "$OUT"

# 検証（空でない・データが入っている・改ざん検知用のハッシュ）
ls -l "$OUT"
grep -c 'INSERT INTO' "$OUT"
sha256sum "$OUT" | tee "$OUT.sha256"
```

- 失敗したらアラート（AL-01 相当）。空ファイルや `INSERT` 0 件は失敗扱い。
- 保存先はリポジトリ外。暗号化する場合の例: `age -r <公開鍵> -o "$OUT.age" "$OUT"`（鍵は別管理）。
- 保持期間を過ぎたファイルは削除する（削除も記録する）。

### 5.3 復旧 1: Time Travel（まずこれ）

```bash
pnpm exec wrangler d1 time-travel info dtcp-5d-evm-prod
# 現在の bookmark と、過去時点の bookmark を確認

pnpm exec wrangler d1 time-travel restore dtcp-5d-evm-prod \
  --timestamp="2026-12-07T12:00:00Z"
# 出力される「元に戻すための bookmark」を必ず記録する
```

- **破壊的**: DB をその場で上書きする。実行中クエリはキャンセルされる。
- 復元後は `/api/health` とスモークで確認する。
- 復元は 10 回/10 分の制限がある（2026-12 時点）。

### 5.4 復旧 2: export から新しい D1 へ

```bash
pnpm exec wrangler d1 create dtcp-5d-evm-prod-restore-20261207
pnpm exec wrangler d1 execute dtcp-5d-evm-prod-restore-20261207 --remote \
  --file="$HOME/dtcp-backups/prod/dtcp-5d-evm-prod-20261207-0200.sql"

# 件数確認
pnpm exec wrangler d1 execute dtcp-5d-evm-prod-restore-20261207 --remote --json \
  --command "SELECT (SELECT count(*) FROM projects) AS projects, (SELECT count(*) FROM app_users) AS users"
```

- 既存 DB へ上書きインポートしない（テーブル衝突）。
- 切り替える場合は、設定の `database_id` を差し替えて再配備（承認が必要）。切替後は旧 DB をすぐ削除しない（export を取ってから）。

### 5.5 復旧訓練（四半期に 1 回、**架空の頻度**）

1. 最新 export から復元用 D1 を作成し、件数（1 / 22 / 20 / 10 / 2）を確認する。
2. Time Travel の `info` で bookmark を取得し、`restore` の手順を机上確認する（本番では実行しない）。
3. 目標値（**架空**）: RPO 24 時間 / RTO 2 時間。結果と所要時間を記録する。
4. 復元用 D1 は訓練後に削除する（承認の上で。破壊的）。

---

## 6. インシデント対応

### 6.1 重大度（**架空の定義**）

| 重大度 | 例                                                         | 初動       | 連絡                  |
| ------ | ---------------------------------------------------------- | ---------- | --------------------- |
| P1     | 全画面/全 API が使えない、未認証で本文が見える、データ消失 | 15 分以内  | 承認者 + 利用者へ即時 |
| P2     | 特定の 1 名がログインできない、一部機能の 403/500          | 1 時間以内 | 承認者へ              |
| P3     | 表示崩れ、ログのノイズ、性能の軽微な劣化                   | 次の営業日 | 記録のみ              |

### 6.2 初動（共通）

1. **影響の確認**: 未認証 `/` のステータス、認証付き `/api/health`、`wrangler tail`、Access ログ。
2. **直近の変更を確認**: 配備（`deployments list`）、Secret 変更、Access ポリシー変更、D1 Migration、Seed。
3. **切り分け**: エッジ / Access / Worker / D1 / アプリ / データ のどこか。
4. **一次対応**: ロールバック（[配備手順](./deployment.md) §10）、Time Travel、Secret 再設定、Access 修正。
5. **記録**: 時刻・症状・判断・実行コマンド・結果を時系列で残す。
6. **復旧確認**: スモーク（`node scripts/smoke-prod.mjs`）+ 手動 OTP で画面確認。
7. **事後**: 24 時間以内に一次メモ、5 営業日以内に振り返り（§6.5）。

### 6.3 プレイブック

#### A. 全 API が 401 / `configReady=false`

- 確認: `/api/health` の `configReady`、Secret 名の一覧、Access の 302。
- 原因候補: `ACCESS_AUD` / `ACCESS_TEAM_DOMAIN` の未設定・誤り、メール形式不正、Secret の上書きミス。
- 対応: 正しい値で Secret を再設定 → `/api/health` を再確認。AUD は Access アプリの `aud` と一致させる。

#### B. 全 API が 503 / `db=error`

- 確認: D1 の状態、`wrangler d1 execute ... "SELECT 1"`、Cloudflare Status。
- 原因候補: D1 障害、binding の誤り、DB の削除。
- 対応: Cloudflare の Status を確認。binding なら設定を修正して再配備。D1 障害なら待機し、復旧後にスモーク。

#### C. `me` が 403 `not_provisioned`

- 確認: ログインしたメールが `app_users` に存在するか（`SELECT email, role, is_active`）。
- 対応: `ADMIN_EMAIL` / `USER_EMAIL` の Secret と Access グループのメールを一致させ、`POST /api/admin/seed`（`{}`）で `app_users` を upsert する。

#### D. サービストークンで 401 / 403 `service_not_allowed` / 302

- 401: JWT が検証できない（AUD・team domain・署名）。Secret と Access アプリを確認。
- 403 `service_not_allowed`: Worker の `ACCESS_SERVICE_TOKEN_IDS` に Client ID が無い。Secret を設定（配備は不要、Secret 反映のみ）。
- 302: Access の Service Auth ポリシーにトークンが含まれていない。ポリシーを確認。

#### E. 画面が 522 / TLS エラー

- 確認: custom domain の状態、DNS レコード（自動作成）、証明書の発行状況。
- 対応: 数分待つ。解消しない場合、route の設定と Zone の状態を確認。Access アプリは削除しない。

#### F. ログインできない（1 名）

- 確認: Access グループのメンバー、IdP（One-time PIN のメール到達）、ポリシー、`app_users.is_active`。
- 注意: グループ変更は Staging にも影響する。変更した場合は Staging の 302 も確認。

#### G. `version` / `commit` が期待と違う

- 確認: `wrangler deployments list`、直近の配備ログ、`--var` の値。
- 対応: 正しい `APP_VERSION` / `APP_COMMIT` で再配備。ロールバックした場合は意図どおりか確認。

#### H. 秘密情報の漏洩疑い

1. 影響範囲を特定（どの Secret / トークン / どこに露出したか）。
2. **即時ローテーション**: Access サービストークン（§7.3）、必要なら `ACCESS_AUD` を含む Secret の再設定。
3. アクセスログ・監査ログ（`audit_log`）を保全する。
4. 必要ならサービス停止（Access アプリは削除せず、ポリシーで拒否する）。
5. 記録と報告。証跡を消さない。

### 6.4 連絡テンプレート

```text
[5D EVM 本番] <P1/P2> <症状> / 検知 <時刻> / 影響 <範囲> / 対応 <実施中/復旧> / 次回更新 <時刻>
```

### 6.5 振り返り（ポストモーテム）

- 時系列（検知・初動・復旧・終息）
- 影響（利用者・データ・時間）
- 根本原因（1 つに絞る。推測は推測と書く）
- 再発防止（担当・期限）
- 検知は早かったか / 手順は機能したか / 証跡は足りたか

---

## 7. 鍵・資格情報のローテーション

### 7.1 対象と頻度（**架空の頻度**）

| 対象                                     | 頻度           | 契機                      | 影響範囲                       |
| ---------------------------------------- | -------------- | ------------------------- | ------------------------------ |
| Access サービストークン（Secret）        | 90 日          | 漏洩疑い・担当変更        | 自動スモークが一時失敗         |
| `ACCESS_SERVICE_TOKEN_IDS`（許可リスト） | トークン変更時 | トークン差し替え          | 自動スモーク                   |
| `ADMIN_EMAIL` / `USER_EMAIL`             | 変更時         | 担当変更・退任            | ログイン・ロール（Staging も） |
| `ACCESS_AUD`                             | アプリ再作成時 | Access アプリを作り直した | 全 API（fail closed）          |
| `ACCESS_TEAM_DOMAIN`                     | 組織変更時     | Zero Trust 組織の変更     | 全 API（fail closed）          |
| Cloudflare API トークン                  | 90 日          | 漏洩疑い・担当変更        | 配備・運用操作                 |

### 7.2 メールアドレスの変更（`ADMIN_EMAIL` / `USER_EMAIL`）

順序が重要です（旧 admin で Seed を実行する必要があるため）。

1. 新しいメールを Access グループ `5D EVM Users` に追加（**Staging にも影響**）。
2. Worker Secret `ADMIN_EMAIL`（または `USER_EMAIL`）を新しい値に更新。
3. 旧 admin（またはサービストークン）で `POST /api/admin/seed`（`{}`）を実行し、`app_users` を upsert（`seeded:false` でもユーザーは更新される）。
4. 新しいメールで OTP ログインし、`/api/me` の `role` を確認。
5. 旧メールを Access グループから削除。Staging のログインも確認。
6. `app_users` の旧行は残る（Access でブロックされる）。必要なら `is_active=0` に更新（任意・記録する）。

```bash
# 反映後の確認（メールは画面で確認し、証跡には書かない）
export CF_ACCESS_CLIENT_ID='<CLIENT_ID>'
export CF_ACCESS_CLIENT_SECRET='<CLIENT_SECRET>'
curl -sS https://evm-app.mirai-dx-platform.com/api/me \
  -H "CF-Access-Client-Id: ${CF_ACCESS_CLIENT_ID}" \
  -H "CF-Access-Client-Secret: ${CF_ACCESS_CLIENT_SECRET}" | jq '{role, authMode}'
```

### 7.3 Access サービストークンのローテーション

1. Zero Trust → Access controls → Service credentials → Service Tokens → 対象 → **Rotate secret**。
2. 猶予期間（1 時間〜30 日）を設定できる。猶予中は旧 Secret も有効。
3. 新しい Client Secret を保管し、自動化側の環境変数を更新する。
4. スモークで確認（`node scripts/smoke-prod.mjs`）。
5. 猶予終了後、旧 Secret が無効になったことを確認。

- **Client ID は変わらない**ため、Worker の `ACCESS_SERVICE_TOKEN_IDS` と Access ポリシーの `token_id` はそのまま。
- トークンを**作り直す**場合は、Client ID が変わる。Access ポリシーの `include` を新トークンに差し替え、Secret `ACCESS_SERVICE_TOKEN_IDS` を更新し、旧ポリシーを削除する。

### 7.4 `ACCESS_AUD` のローテーション

- AUD は Access アプリに紐づく。**アプリを作り直した場合のみ**変わる（ポリシー変更では変わらない）。
- 手順: 新アプリ作成 → `aud` 取得 → Secret `ACCESS_AUD` 更新 → `/api/health` で `configReady=true` → スモーク → 旧アプリ削除（切替後）。
- 途中は fail closed（全 API 401）。メンテナンス時間内に行う。

### 7.5 ローテーション後の確認（共通）

```bash
node scripts/smoke-prod.mjs
CF_ACCESS_CLIENT_ID=... CF_ACCESS_CLIENT_SECRET=... \
EXPECT_VERSION="$APP_VERSION" EXPECT_COMMIT="$APP_COMMIT" \
node scripts/smoke-prod.mjs
```

- スモーク PASS、`/api/health` の `configReady=true`、`/api/me` のロールが期待どおり。
- 証跡に「何を・いつ・なぜローテーションしたか」を残す（値は書かない）。

---

## 8. コスト（**すべて架空のデモ値**）

> 以下は運用イメージのための架空の試算です。実際の請求額ではありません。Cloudflare の料金・無料枠は変わります。有料プランへの変更は承認が必要です。

| 項目              | 前提（架空）                            | 月額（架空） |
| ----------------- | --------------------------------------- | ------------ |
| Workers           | Free 枠内（低トラフィック・2 名）       | 0 円         |
| D1                | Free 枠内（500MB 未満、読み書き少量）   | 0 円         |
| Cloudflare Access | Free（50 ユーザーまで、既存文書の記載） | 0 円         |
| Workers Logs      | 既定の保持・少量                        | 0 円         |
| 外形監視（任意）  | 無料枠の外形監視                        | 0 円         |
| バックアップ保管  | 手元の暗号化ストレージ                  | 0 円         |
| **合計**          |                                         | **0 円**     |

コストが動く要因:

- リクエスト数・CPU 時間（Workers）、D1 の読み書き・ストレージ、ログの取り込み量。
- export の保存量（日次 30 日 + 週次 + 月次）。
- 2026-12-01 以降、Cloudflare のログ/トレースは新しい Observability の料金体系に移行している（公式の Pricing を確認）。ログ取り込みを増やす場合は費用を確認する。

ガードレール:

- 月次のコスト確認（§9）。閾値超過は AL-07。
- 有料化・プラン変更・大量のログ取り込みは、申請・承認の上で行う。
- 無料枠の上限（D1: DB 数 10・DB サイズ 500MB・アカウント 5GB、Time Travel 7 日）に近づいたら、データ整理か有料化の判断をする。

---

## 9. 定期作業

| 頻度   | 作業                                                                    | 記録         |
| ------ | ----------------------------------------------------------------------- | ------------ |
| 日次   | `/` の 302、認証付き `/api/health`、5xx/ログ確認、前日の export 検証    | 運用ログ     |
| 週次   | Access グループのメンバー（2 名）・ポリシー、D1 件数、`version/commit`  | 運用ログ     |
| 月次   | 復旧訓練（四半期でも可）、コスト確認、依存更新の計画、ランブック見直し  | 議事メモ     |
| 四半期 | フル復旧訓練（export → 新 D1）、ローテーション（トークン/API トークン） | 訓練記録     |
| 変更時 | 配備・Secret 変更・Access 変更・Migration のたびに、受入スモークと証跡  | リリース記録 |

---

## 10. 既知の制約

- 実データは未投入。実データを扱うには、ロール分離・監査・保持期間・暗号化の設計が必要（別承認）。
- Entra ID SSO / MFA は未実装。Access の One-time PIN とアプリ内 `app_users` のみ。
- 監査ログはアプリからの追記のみ。DB 権限による改ざん防止・WORM は無い。
- 自動スモーク用トークンは admin 相当。読み取り専用ロールは未実装。
- Access グループは Staging と共有。メンバー変更は両環境に影響。
- 監視は最小構成。24/7 の当番・自動修復・SLA は無い。
- 本番配備は手動。CI/CD からの自動配備は無い。
- D1 は Cloudflare の単一 DB。リージョン固定・読み取りレプリカ・マルチリージョン DR は未設定。
- ログイン試行制限はパスワードモードのみ（Access モードは Cloudflare 側の認証）。
