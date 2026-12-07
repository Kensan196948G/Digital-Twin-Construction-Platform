# 本番受入（Go/No-Go チェックリストと試験手順）

対象: サーバ版 5D EVM の本番環境（`https://evm-app.mirai-dx-platform.com` / Worker `dtcp-5d-evm-prod` / D1 `dtcp-5d-evm-prod`）。

> この受入は、配備（[deployment.md](./deployment.md)）が完了し、`node scripts/smoke-prod.mjs` が PASS している状態から始めます。
> **未実施・失敗を「成功」として扱いません。** Must の 1 つでも未達なら **No-Go** です。実施できない項目は理由と代替証跡を記録し、承認者の判断を仰ぎます。
> 性能・可用性の閾値は **架空のデモ値** です。実際の合意値ではありません。

---

## 1. 受入の前提

| 項目            | 前提                                                                                  |
| --------------- | ------------------------------------------------------------------------------------- |
| 承認            | 本番変更の Approval PR が Y 承認済み                                                  |
| 配備            | 対象コミットが配備済みで、Version ID と `APP_VERSION` / `APP_COMMIT` を記録済み       |
| Seed            | `POST /api/admin/seed` 済み（`projectId=proj-demo-5d`）                               |
| スモーク        | `scripts/smoke-prod.mjs` が PASS（失敗がある場合は受入を開始しない）                  |
| 利用者          | Access グループの 2 名（admin / user）がログインできる状態                            |
| 証跡置き場      | リポジトリ外または `docs/evidence/production/<YYYY-MM-DD>/`（秘密・メールを含めない） |
| 作業者 / 確認者 | 作業者と確認者を分ける。可能なら 2 名で相互確認する                                   |

### 1.1 受入で使う値（**架空のデモデータ**）

| 項目              | 期待値                                                       |
| ----------------- | ------------------------------------------------------------ |
| 現場              | 1 件（`DEMO-5D-001` / BAC 10 億円 / 2026-04-01〜2027-03）    |
| 部材 / イベント   | 22 件 / 20 件（承認済み 18 + 承認待ち 2）                    |
| スナップショット  | 10 件                                                        |
| app_users         | 2 件（admin 1 / user 1）                                     |
| 指標（Seed 直後） | PV 7.50 億 / EV 5.99 億 / AC 6.62 億 / CPI 0.906 / SPI 0.799 |
| 判定              | 要対策                                                       |
| 紐づけ率          | 90%                                                          |
| 標準 EAC          | 11.04 億円                                                   |

> F-05（起票→承認）を実施すると EV が増えます（例: +0.25 億）。**指標の確認は F-05 より先**に行ってください。実施後の値の変化は受入記録に残します（デモデータのため許容）。

---

## 2. 判定ルール

- 各項目は **Must**（必須）と **Should**（推奨）に分かれます。
- **Must がすべて Go** → 受入 Go。
- Should が No-Go の場合は、理由・影響・代替・期限を記録し、承認者が Waiver を判断します。
- 「未実施」は Go ではありません。実施できない場合は No-Go として扱い、理由を記録します。
- 判定は作業者と確認者の 2 名で行い、承認者が最終承認します。

---

## 3. Go/No-Go チェックリスト

### 3.1 機能（F）

| ID   | 必須   | 確認内容                       | 判定基準                                                                      | 証跡                     |
| ---- | ------ | ------------------------------ | ----------------------------------------------------------------------------- | ------------------------ |
| F-01 | Must   | `/api/health`（認証付き）      | HTTP 200 / `ok=true` / `configReady=true` / `db=ok` / `appEnv=production`     | `health.json`            |
| F-02 | Must   | 版数・コミット                 | `/api/health` の `version` / `commit` が配備記録と一致                        | `health.json` + 配備記録 |
| F-03 | Must   | Seed の件数                    | projects=1 / elements=22 / events=20 / snapshots=10 / users=2                 | `sql-counts.json`        |
| F-04 | Must   | ダッシュボード（読み取り）     | PV 7.50 億 / EV 5.99 億 / CPI 0.906 / SPI 0.799 / 判定「要対策」/ 紐づけ 90%  | 画面 + API 応答          |
| F-05 | Must   | 起票 → 承認 → EV 更新 → 再読込 | 起票 201 / 承認 200 / EV が増える / 再読込後も保持（**デモデータを1件追加**） | 画面 + API 応答          |
| F-06 | Must   | 却下と二重処理                 | 却下で EV 不変 / 既処理の再承認は 409                                         | 画面 + API 応答          |
| F-07 | Must   | 監査ログ                       | `approve` / `reject` / `seed` が記録される                                    | 画面 + `audit` 応答      |
| F-08 | Should | 原価追加・再ベースライン       | admin で実行でき、指標と履歴が更新される                                      | 画面 + API 応答          |

### 3.2 権限・アクセス（A）

| ID   | 必須 | 確認内容                               | 判定基準                                                                    | 証跡                   |
| ---- | ---- | -------------------------------------- | --------------------------------------------------------------------------- | ---------------------- |
| A-01 | Must | 未認証で `/`                           | 302 かつ `Location` が `*.cloudflareaccess.com`。本文が返らない             | `curl` 出力            |
| A-02 | Must | 未認証で `/api/health`                 | 302（Access 経由）。200 は重大                                              | `curl` 出力            |
| A-03 | Must | admin のロール                         | `/api/me` が `role=admin` / `authMode=access`                               | `me-admin.json`        |
| A-04 | Must | user のロール                          | `/api/me` が `role=user`。承認・監査・Seed が 403、管理ナビ非表示           | 画面 + API 応答        |
| A-05 | Must | グループ外のメール                     | Access でログインできない（`403` / 拒否画面）                               | 画面（メールはマスク） |
| A-06 | Must | 偽装ヘッダ                             | Access 経由で `Cf-Access-Authenticated-User-Email` を付けても本文が返らない | `curl` 出力            |
| A-07 | Must | 不正 JWT（別 AUD・期限切れ・署名不正） | CI の統合テストで 401。本番では再現しないため、テスト結果を証跡にする       | CI 結果                |
| A-08 | Must | パスワードログインの無効化             | `POST /api/auth/login` が 404（access モード）                              | `curl` 出力            |

### 3.3 セキュリティ（S）

| ID   | 必須   | 確認内容                   | 判定基準                                                                          | 証跡                     |
| ---- | ------ | -------------------------- | --------------------------------------------------------------------------------- | ------------------------ |
| S-01 | Must   | `workers.dev` 経路         | `https://dtcp-5d-evm-prod.<subdomain>.workers.dev` が 404/到達不可                | `curl` 出力              |
| S-02 | Must   | `preview_urls`             | プレビュー URL が無効（有効な URL が存在しない）                                  | ダッシュボードのスクショ |
| S-03 | Must   | `AUTH_MODE=access`         | `/api/me` の `authMode=access`、パスワードログイン不可（A-08 と同じ）             | `me-*.json`              |
| S-04 | Must   | セキュリティヘッダ         | `/api/health` に `X-Content-Type-Options` / `X-Frame-Options` / `Referrer-Policy` | スモーク + `curl -I`     |
| S-05 | Must   | 秘密情報の非露出           | 応答・ログ・エラーにメール以外の秘密情報（AUD・トークン・Cookie）が出ない         | ログ確認 + レビュー      |
| S-06 | Must   | 同一オリジン以外の書き込み | `Origin: https://evil.example` を付けた POST が 403                               | `curl` 出力              |
| S-07 | Must   | Access の保護範囲          | `/`・`/api/*` の双方が 302。バイパスしたパスがない                                | スモーク + 目視          |
| S-08 | Should | API トークンの最小権限     | 配備・運用に使うトークンの権限が最小限。不要なトークンが無い                      | ダッシュボード           |

### 3.4 性能（P、**閾値は架空**）

| ID   | 必須   | 確認内容             | 判定基準（架空）                     | 証跡            |
| ---- | ------ | -------------------- | ------------------------------------ | --------------- |
| P-01 | Must   | `/api/health` の応答 | 10 回計測で最大 500ms 以下           | `timing.txt`    |
| P-02 | Must   | ダッシュボードの応答 | 10 回計測で最大 1,500ms 以下         | `timing.txt`    |
| P-03 | Must   | 受入中の 5xx         | 0 件（Workers Logs / Metrics）       | スクショ        |
| P-04 | Should | 初回画面表示         | 3 秒以内（社内回線）。アセットが 200 | 画面 + DevTools |

### 3.5 運用（O）

| ID   | 必須   | 確認内容         | 判定基準                                                 | 証跡              |
| ---- | ------ | ---------------- | -------------------------------------------------------- | ----------------- |
| O-01 | Must   | Workers Logs     | 受入中のリクエストがログに出ている                       | スクショ          |
| O-02 | Must   | アラート         | 通知先が設定済み（未設定なら手動監視の当番と頻度を記録） | 設定スクショ      |
| O-03 | Must   | バックアップ     | `wrangler d1 export` が成功し、`sha256` とサイズを記録   | `export.txt`      |
| O-04 | Must   | ロールバック準備 | 直前 Version ID を特定し、手順を机上確認（実行はしない） | `deployments.txt` |
| O-05 | Should | 復旧訓練         | Staging または復元用 D1 で restore を訓練                | 訓練記録          |
| O-06 | Must   | Access ログ      | 2 名のログイン成功が記録されている                       | スクショ          |

### 3.6 証跡（E）

| ID   | 必須 | 確認内容       | 判定基準                                                                  |
| ---- | ---- | -------------- | ------------------------------------------------------------------------- |
| E-01 | Must | 配備証跡       | Version ID / `APP_VERSION` / `APP_COMMIT` / 日時 / 作業者                 |
| E-02 | Must | スモーク証跡   | `smoke-prod.mjs` の JSON（PASS）                                          |
| E-03 | Must | SQL 証跡       | 件数・`app_users`・Migration の結果                                       |
| E-04 | Must | 画面証跡       | Access ログイン / ダッシュボード / admin と user の差分（メールはマスク） |
| E-05 | Must | 承認・判定記録 | 承認 PR、作業者・確認者・承認者、Go/No-Go の理由                          |

---

## 4. 受入試験の手順

証跡は `docs/evidence/production/<YYYY-MM-DD>/` に保存します（メール・トークン・Cookie を含めない）。

### 4.1 準備

```bash
export BASE='https://evm-app.mirai-dx-platform.com'
mkdir -p "docs/evidence/production/$(date +%F)"
```

- ブラウザを 2 つ用意（admin / user の OTP ログイン用）。または通常ウィンドウとシークレットウィンドウ。
- サービストークンがある場合は環境変数に設定（値を表示しない）。
- 配備記録（Version ID・`APP_VERSION`・`APP_COMMIT`）を手元に用意。

### 4.2 A-01 / A-02: 未認証ゲート

```bash
curl -sS -o /dev/null -w 'GET /            %{http_code} %{redirect_url}\n' "$BASE/"
curl -sS -o /dev/null -w 'GET /api/health  %{http_code} %{redirect_url}\n' "$BASE/api/health"
```

期待: どちらも `302` で `https://<team>.cloudflareaccess.com/...`。`200` なら **その場で No-Go**（Access が効いていない）。

### 4.3 認証済みの基本（F-01 / F-02 / A-03）

サービストークンがある場合:

```bash
curl -sS "$BASE/api/health" \
  -H "CF-Access-Client-Id: ${CF_ACCESS_CLIENT_ID}" \
  -H "CF-Access-Client-Secret: ${CF_ACCESS_CLIENT_SECRET}" \
  | tee "docs/evidence/production/$(date +%F)/health.json" | jq .

curl -sS "$BASE/api/me" \
  -H "CF-Access-Client-Id: ${CF_ACCESS_CLIENT_ID}" \
  -H "CF-Access-Client-Secret: ${CF_ACCESS_CLIENT_SECRET}" \
  | tee "docs/evidence/production/$(date +%F)/me.json" | jq '{role, authMode, appEnv}'
```

トークンが無い場合は、ブラウザの admin ログイン後に DevTools コンソールで:

```js
await fetch('/api/health').then((r) => r.json());
await fetch('/api/me').then((r) => r.json());
```

期待: F-01 / F-02 / A-03 の判定基準どおり（`version` / `commit` は配備記録と照合）。

### 4.4 件数（F-03）

```bash
pnpm exec wrangler d1 execute dtcp-5d-evm-prod --remote \
  --config .wrangler/prod/config.prod.resolved.json --json \
  --command "SELECT (SELECT count(*) FROM projects) AS projects, (SELECT count(*) FROM bim_elements) AS elements, (SELECT count(*) FROM progress_events) AS events, (SELECT count(*) FROM metric_snapshots) AS snapshots, (SELECT count(*) FROM app_users) AS users" \
  | tee "docs/evidence/production/$(date +%F)/sql-counts.json"
```

期待: `1 / 22 / 20 / 10 / 2`。

### 4.5 ダッシュボード（F-04、**F-05 より先**）

ブラウザで admin ログイン → ダッシュボード。または:

```bash
PROJECT_ID="$(curl -sS "$BASE/api/projects" -H "CF-Access-Client-Id: ${CF_ACCESS_CLIENT_ID}" -H "CF-Access-Client-Secret: ${CF_ACCESS_CLIENT_SECRET}" | jq -r '.projects[0].id')"
curl -sS "$BASE/api/projects/${PROJECT_ID}/dashboard" \
  -H "CF-Access-Client-Id: ${CF_ACCESS_CLIENT_ID}" \
  -H "CF-Access-Client-Secret: ${CF_ACCESS_CLIENT_SECRET}" \
  | tee "docs/evidence/production/$(date +%F)/dashboard.json" \
  | jq '{bac: .metrics.bac, pv: .metrics.pv, ev: .metrics.ev, ac: .metrics.ac, cpi: .metrics.cpi, spi: .metrics.spi, judgment: .judgment.label, linkRate: .linkIntegrity.linkRatePct}'
```

期待: F-04 の値。画面の表示と一致すること。スクリーンショットを保存。

### 4.6 起票 → 承認（F-05）

admin で実施します（デモデータを 1 件追加します）。

1. 画面「完了確定」で、**未完了の部材**を 1 つ選び、イベント「完了」・完了日（現場の基準日）・証跡メモを入れて起票する。Seed のデモ部材では `el-demo-設備-04` が確実（Staging のスモークでも使用）。
2. ダッシュボードの EV を記録（実施前）。
3. 「承認」→ EV が増えることを確認。
4. 再読み込みして EV が保持されることを確認。
5. 監査ログ（F-07）に `approve` が増えることを確認。

API で行う場合の例（`elementId` は `/api/projects/:id/elements` から選ぶ）:

```bash
curl -sS -X POST "$BASE/api/projects/${PROJECT_ID}/progress-events" \
  -H "CF-Access-Client-Id: ${CF_ACCESS_CLIENT_ID}" \
  -H "CF-Access-Client-Secret: ${CF_ACCESS_CLIENT_SECRET}" \
  -H 'content-type: application/json' \
  -d '{"elementId":"<elementId>","eventType":"complete","occurredOn":"2026-09-30","note":"acceptance","evidenceRef":"acceptance://prod"}' | jq .
```

期待: `201` とイベント ID。その後:

```bash
curl -sS -X POST "$BASE/api/progress-events/<eventId>/approve" \
  -H "CF-Access-Client-Id: ${CF_ACCESS_CLIENT_ID}" \
  -H "CF-Access-Client-Secret: ${CF_ACCESS_CLIENT_SECRET}" | jq '.metrics.ev'
```

期待: `200` と、実施前より大きい EV。記録: 実施前 EV / 実施後 EV / イベント ID（受入記録に残す）。

> 注: 既に完了済みの部材を選ぶと 409 などになります。未完了の部材を選んでください。受入で追加したイベントはデモデータの履歴として残ります（削除しない）。

### 4.7 却下と二重処理（F-06）

- 別の起票を用意し、admin で「却下」→ EV が変わらないこと。
- 同じイベントをもう一度承認 → `409 conflict`。

### 4.8 権限マトリクス（A-04 / A-05 / A-08）

user でログイン（別ブラウザ）し、DevTools コンソールで:

```js
await fetch('/api/me').then((r) => r.json()); // role: 'user'
await fetch('/api/projects').then((r) => r.json()); // 200
await fetch('/api/projects/<PROJECT_ID>/audit').then((r) => r.status); // 403
await fetch('/api/progress-events/<EVENT_ID>/approve', { method: 'POST' }).then((r) => r.status); // 403
```

- UI: 管理ナビ（対策・再ベースライン / 監査）が出ないこと。承認ボタンが「承認は管理者」になっていること。
- A-05: グループ外のメールで Access ログインを試み、拒否されること（メールはマスクして記録）。
- A-08: `curl -sS -o /dev/null -w '%{http_code}\n' -X POST "$BASE/api/auth/login" -H 'content-type: application/json' -d '{"password":"x"}'` が `302`（Access）または `404`（Access 通過後）であること。パスワードでログインできないこと。

### 4.9 セキュリティ（S-01 / S-04 / S-06 / S-07）

```bash
# S-01: workers.dev（サブドメインはダッシュボードで確認）
curl -sS -o /dev/null -w 'workers.dev %{http_code}\n' "https://dtcp-5d-evm-prod.<subdomain>.workers.dev/" || true

# S-04: セキュリティヘッダ（認証付き。HEAD ではなく GET で確認）
curl -sS -D - -o /dev/null "$BASE/api/health" \
  -H "CF-Access-Client-Id: ${CF_ACCESS_CLIENT_ID}" \
  -H "CF-Access-Client-Secret: ${CF_ACCESS_CLIENT_SECRET}" \
  | grep -iE 'x-content-type-options|x-frame-options|referrer-policy'

# S-06: 同一オリジン以外からの書き込み（認証付き）
curl -sS -o /dev/null -w 'forbidden_origin %{http_code}\n' -X POST "$BASE/api/projects/${PROJECT_ID}/recalculate" \
  -H "CF-Access-Client-Id: ${CF_ACCESS_CLIENT_ID}" \
  -H "CF-Access-Client-Secret: ${CF_ACCESS_CLIENT_SECRET}" \
  -H 'origin: https://evil.example' -H 'content-type: application/json' -d '{}'

# S-07: 未認証の代表パス
for p in / /api/health /api/me /api/projects; do
  curl -sS -o /dev/null -w "$p %{http_code}\n" "$BASE$p"
done
```

期待: workers.dev は `404`（または接続不可）、ヘッダ 3 種が存在、`403`（`forbidden_origin`）、全パス `302`。

S-05: 受入中の `wrangler tail` と Workers Logs を確認し、AUD・トークン・Cookie が出ていないこと。エラー応答に内部情報が出ていないこと（`{ error: { code, message } }` のみ）。

S-02: Workers ダッシュボードの「Preview URLs」が無効であることをスクリーンショットで記録。

A-06: 偽装ヘッダの確認（未認証で付与しても Access が先に返す）:

```bash
curl -sS -o /dev/null -w '%{http_code}\n' "$BASE/" \
  -H 'Cf-Access-Authenticated-User-Email: someone@example.com'
```

期待: `302`（本文が返らない）。Access を通過した状態での偽装は、Access がヘッダを上書きするため成立しない（A-07 は CI の JWT テストで担保）。

### 4.10 性能（P-01 / P-02、**閾値は架空**）

```bash
for i in $(seq 1 10); do
  curl -sS -o /dev/null -w '%{time_total}\n' "$BASE/api/health" \
    -H "CF-Access-Client-Id: ${CF_ACCESS_CLIENT_ID}" \
    -H "CF-Access-Client-Secret: ${CF_ACCESS_CLIENT_SECRET}"
done | tee "docs/evidence/production/$(date +%F)/timing-health.txt"

for i in $(seq 1 10); do
  curl -sS -o /dev/null -w '%{time_total}\n' "$BASE/api/projects/${PROJECT_ID}/dashboard" \
    -H "CF-Access-Client-Id: ${CF_ACCESS_CLIENT_ID}" \
    -H "CF-Access-Client-Secret: ${CF_ACCESS_CLIENT_SECRET}"
done | tee "docs/evidence/production/$(date +%F)/timing-dashboard.txt"
```

判定: 10 回の最大値が P-01 / P-02 の基準内。基準外は理由（回線・実行場所）を記録し、承認者が判断。

P-03: 受入中の Workers Metrics / Logs で 5xx が 0 件であることを確認。

### 4.11 運用（O-01 〜 O-06）

```bash
# O-03: バックアップ（export 本体は証跡に置かず、サイズとハッシュだけを残す）
mkdir -p ~/dtcp-backups/prod "docs/evidence/production/$(date +%F)"
OUT="$HOME/dtcp-backups/prod/dtcp-5d-evm-prod-$(date +%F).sql"
pnpm exec wrangler d1 export dtcp-5d-evm-prod --remote --output "$OUT"
ls -l "$OUT" | tee "docs/evidence/production/$(date +%F)/export.txt"
sha256sum "$OUT" | tee -a "docs/evidence/production/$(date +%F)/export.txt"
grep -c 'INSERT INTO' "$OUT"
```

> export は個人情報（メール）を含む。証跡ディレクトリには置かず、サイズとハッシュだけを残す。`~/dtcp-backups` はアクセス制限し、共有しない。

```bash
# O-04: 直前 Version ID の特定
pnpm exec wrangler deployments list --config .wrangler/prod/config.prod.resolved.json \
  | tee "docs/evidence/production/$(date +%F)/deployments.txt"
```

O-01: ダッシュボード → Workers Logs で受入中のリクエストが見えること（スクショ）。
O-02: 通知設定（または手動監視の当番・頻度）を記録。
O-05: Staging または復元用 D1 で `d1 time-travel info` → `restore` の訓練（本番では実行しない）。
O-06: Zero Trust → Logs → Access requests で 2 名のログイン成功を確認。

### 4.12 証跡と判定

- 証跡ファイルを一覧化し、各チェックリストの「証跡」欄と対応させる。
- メール・トークン・Cookie・AUD は保存しない（必要ならマスク）。
- 判定表を作業者・確認者が記入し、承認者が Go/No-Go を決定する。

---

## 5. 証跡の保存

推奨構成（例）:

```text
docs/evidence/production/2026-12-07/
  01-deploy.txt          # 配備出力 / Version ID / APP_VERSION / APP_COMMIT
  02-smoke.json          # smoke-prod.mjs の PASS
  03-sql-counts.json     # projects/elements/events/snapshots/users
  04-health.json         # /api/health
  05-me-admin.json       # role=admin
  06-me-user.json        # role=user
  07-dashboard.json      # 指標（マスク不要。架空データ）
  08-admin-dashboard.png
  09-user-forbidden.png  # 403 / 管理ナビ非表示
  10-access-login.png    # Access ログイン画面（メールはマスク）
  11-timing-health.txt
  12-timing-dashboard.txt
  13-deployments.txt     # ロールバック対象
  14-export.txt          # サイズ・sha256（SQL 本体は置かない）
  15-access-logs.png
```

- 証跡の保持期間は **架空**: リリース単位で 2 年。
- 秘密情報が写り込んだ場合は、そのファイルを削除し、再取得する（履歴に残さない）。

---

## 6. サインオフ

| 項目                         | 記入内容 |
| ---------------------------- | -------- |
| 受入日時                     |          |
| 対象コミット / Version ID    |          |
| `APP_VERSION` / `APP_COMMIT` |          |
| Must の Go 数 / 総数         |          |
| Should の Waiver（理由）     |          |
| 未実施項目と理由             |          |
| 判定（Go / No-Go）           |          |
| 作業者（署名）               |          |
| 確認者（署名）               |          |
| 承認者（署名）               |          |
| 次回見直し                   |          |

---

## 7. 付録

### 7.1 ロールマトリクス（期待）

| 操作                               | user | admin |
| ---------------------------------- | :--: | :---: |
| ダッシュボード・部材・イベント閲覧 |  ✅  |  ✅   |
| 完了確定の起票                     |  ✅  |  ✅   |
| 承認 / 却下                        | 403  |  ✅   |
| 原価追加 / 対策 / 再ベースライン   | 403  |  ✅   |
| 監査ログ / スナップショット        | 403  |  ✅   |
| Seed                               | 403  |  ✅   |

### 7.2 よくある No-Go と確認先

| 症状                           | 確認先                                                   |
| ------------------------------ | -------------------------------------------------------- |
| `/api/health` が 302           | Access の Service Auth ポリシー、トークンの値            |
| `configReady=false`            | [deployment.md](./deployment.md) §6 の 4 つの Secret     |
| `role=user` で管理操作ができる | `app_users` の role、`requireAdmin` の適用（コード）     |
| 未認証で 200                   | Access アプリの domain / ポリシー。即時エスカレーション  |
| 指標が期待値と違う             | Seed の再実行状況、対象日（as_of）、余分なイベントの有無 |
| スモークの version 不一致      | `--var` の渡し忘れ、別コミットのビルド                   |

### 7.3 受入後にやること

- 監視・アラートの有効化（`operations.md` §4）。
- 日次バックアップの開始と、初回の復旧訓練の予定化。
- 利用者への周知（URL・ログイン方法・デモデータであること）。
- 証跡の保管と、承認 PR へのリンク。
- 残課題（Should の Waiver、既知の制約）をバックログへ。
