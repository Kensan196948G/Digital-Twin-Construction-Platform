# 本番配備手順（`evm-app` / `dtcp-5d-evm-prod`）

対象: サーバ版 5D EVM（Hono + Cloudflare Workers + D1）の本番環境。

> **この手順は 2026-12-07 時点で未実行です。** 配備・Cloudflare API の変更・`git push` は、本番変更の承認（Approval PR の Y 承認）後にのみ行います。
> 順序は「D1 → Migration → Access（AUD 取得）→ Secrets → Worker 配備 → Seed → スモーク → 受入」です。Access を配備より先に作るのは、公開窓を作らないためです（ADR-PROD-004/005）。

作業前に読む: [README](./README.md) / 受入は [acceptance](./acceptance.md) / 運用は [operations](./operations.md)。

---

## 0. 前提と禁止事項

### 0.1 前提

| 項目             | 前提                                                                             |
| ---------------- | -------------------------------------------------------------------------------- |
| 承認             | 本番変更の Approval PR で Y 承認を得ている                                       |
| 対象コミット     | `main` にマージ済みで、CI（`verify`）が成功しているコミット                      |
| ツール           | Node.js 22.12+ / pnpm 10+ / Wrangler 4.171+（`pnpm exec wrangler --version`）    |
| Cloudflare 権限  | Workers Scripts:Edit / D1:Edit / Account Settings:Read（Wrangler 用）            |
| Access API 権限  | Access: Apps and Policies:Edit / Access: Service Tokens:Edit / Zone:Read（任意） |
| メンテナンス時間 | 30 分を想定（**架空のデモ値**。実際は作業者と確認者で決める）                    |
| 連絡             | 作業者・確認者・承認者の 3 名で連絡手段を決めておく                              |

### 0.2 触らないもの（最重要）

| 対象                                                     | 理由                                                        |
| -------------------------------------------------------- | ----------------------------------------------------------- |
| `evm.mirai-dx-platform.com`（Worker `dtcp-d25`）         | D25 第 1 段階が稼働中。変更は別の承認 PR（#21 / #29）       |
| `evm-stg.mirai-dx-platform.com`（`dtcp-5d-evm-preview`） | Staging。本番作業で設定・DB・デプロイを変更しない           |
| D1 `dtcp-5d-evm-preview`                                 | Staging のデータ。`d1 execute` / `d1 delete` の対象にしない |
| Access グループ `5D EVM Users` のメンバー                | 変更すると Staging のアクセスも変わる。2 名固定             |
| ルートの `wrangler.jsonc`                                | Staging 用。本番は必ず `--config` で本番設定を指定する      |
| `.github/workflows/*`                                    | 承認 PR の対象。本番配備の CI/CD は行わない（ADR-PROD-008） |
| 既存 DNS レコード（`evm` / `evm-stg` など）              | custom domain の自動作成以外は触らない                      |

### 0.3 環境変数（このドキュメントで使う変数）

秘密値は「値を表示しない」前提で扱います。シェル履歴に残さないため、必要に応じて `read -rs` を使ってください。

```bash
export CF_ACCOUNT_ID='<CLOUDFLARE_ACCOUNT_ID>'
export CF_ZONE_ID='<ZONE_ID>'            # mirai-dx-platform.com
export CF_API_TOKEN='<API_TOKEN>'        # Access/DNS の確認・作成用（Wrangler とは別でもよい）
export PROD_D1_DATABASE_ID='<D1_DATABASE_ID>'
export ACCESS_GROUP_ID='<ACCESS_GROUP_ID>'
export ACCESS_APP_ID='<ACCESS_APP_ID>'
export ACCESS_AUD='<ACCESS_AUD>'
export APP_VERSION='1.0.0'
export APP_COMMIT="$(git rev-parse --short HEAD)"
```

---

## 1. 事前確認（T-1 日〜当日）

すべて「期待値どおり」を確認してから次へ進みます。1 つでも外れたら中断し、記録して相談します。

### 1.1 リポジトリと品質ゲート

```bash
cd /home/kensan/Projects/Mirai-Admin-Platform/Digital-Twin-Construction-Platform
git fetch origin
git checkout main
git pull --ff-only
git status --short          # 空であること（未コミット変更なし）
git rev-parse HEAD          # 配備対象コミット。証跡に記録

pnpm install --frozen-lockfile
pnpm exec wrangler --version
pnpm ci:local               # TEST_DATABASE_URL が必要。format/lint/type/unit/integration/build/secret scan
```

期待: `git status --short` が空、`pnpm ci:local` が PASS。失敗するコミットは配備しない。

```bash
export APP_COMMIT="$(git rev-parse --short HEAD)"
```

### 1.2 Wrangler の認証とアカウント

```bash
pnpm exec wrangler whoami
```

期待: 対象アカウント（Zone `mirai-dx-platform.com` を所有するアカウント）が表示される。`CLOUDFLARE_API_TOKEN` を使う場合は値を表示しない。

### 1.3 既存環境のベースライン（壊さないことの確認）

```bash
# D25 本番: Access ログインへ 302 のままであること
curl -sS -o /dev/null -w 'evm      %{http_code} %{redirect_url}\n' https://evm.mirai-dx-platform.com/

# Staging: Access ログインへ 302 のままであること
curl -sS -o /dev/null -w 'evm-stg  %{http_code} %{redirect_url}\n' https://evm-stg.mirai-dx-platform.com/

# Staging の最新デプロイ（変更していないことの記録）
pnpm exec wrangler deployments list --name dtcp-5d-evm-preview
```

期待: 2 つの URL が `302` で `cloudflareaccess.com` へリダイレクト。`evm-stg` のデプロイ履歴が作業前と同じ。結果を証跡に残す。

### 1.4 本番ホストの空き確認

```bash
dig +short evm-app.mirai-dx-platform.com
curl -sS -o /dev/null -w '%{http_code}\n' https://evm-app.mirai-dx-platform.com/ || true

curl -sS "https://api.cloudflare.com/client/v4/zones/${CF_ZONE_ID}/dns_records?name=evm-app.mirai-dx-platform.com" \
  -H "Authorization: Bearer ${CF_API_TOKEN}" | jq '.result_info.count'

curl -sS "https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT_ID}/access/apps" \
  -H "Authorization: Bearer ${CF_API_TOKEN}" \
  | jq -r '.result[] | select(.domain != null and (.domain | test("evm-app"))) | [.id,.name,.domain] | @tsv'
```

期待: `dig` は空、HTTP は接続不可（`000` など）、DNS 件数 `0`、Access アプリの一致 `0` 件。1 つでも存在する場合は中断（既存の何かと衝突している）。

### 1.5 D1 と Access グループの状態

```bash
# 本番 D1 がまだ無いこと
pnpm exec wrangler d1 list | grep -F 'dtcp-5d-evm-prod' || echo 'OK: dtcp-5d-evm-prod は未作成'

# Access グループ 5D EVM Users のメンバーが 2 名であること
curl -sS "https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT_ID}/access/groups" \
  -H "Authorization: Bearer ${CF_API_TOKEN}" \
  | jq -r '.result[] | select(.name=="5D EVM Users") | [.id,.name,(.include|length)] | @tsv'
```

期待: D1 未作成、グループが 1 件・include 2 件。グループ ID を `ACCESS_GROUP_ID` に記録。

### 1.6 承認記録

証跡に残す: 承認 PR 番号 / 承認日時 / 承認者 / 対象コミット / 作業者 / 確認者。

---

## 2. D1 の作成

```bash
pnpm exec wrangler d1 create dtcp-5d-evm-prod --location apac
```

- `--update-config` は付けません（ルートの `wrangler.jsonc` を書き換えないため）。
- 出力の `database_id` を `PROD_D1_DATABASE_ID` に設定し、証跡に記録します。

```bash
export PROD_D1_DATABASE_ID='<出力のdatabase_id>'
pnpm exec wrangler d1 list | grep -F 'dtcp-5d-evm-prod'
```

期待: 1 行表示され、名前が `dtcp-5d-evm-prod`。

失敗時: 同名が既にある場合は**中断**します。既存 DB を削除・上書きしない（削除は破壊的で承認が必要）。

---

## 3. 本番設定の解決

```bash
export APP_VERSION='1.0.0'
export APP_COMMIT="$(git rev-parse --short HEAD)"

bash scripts/deploy-prod.sh --render-only
```

期待: `.wrangler/prod/config.prod.resolved.json` が生成され、次の検査に通る。

- Worker 名が `dtcp-5d-evm-prod`
- route が `evm-app.mirai-dx-platform.com`（`custom_domain: true`）1 件だけ
- D1 が `binding: DB` / `database_name: dtcp-5d-evm-prod`
- `workers_dev: false` / `preview_urls: false`
- `AUTH_MODE=access` / `APP_ENV=production`
- 設定ファイルに秘密値（`ADMIN_EMAIL` など）が混入していない
- 解決版の出力先がリポジトリ直下から 2 階層（`deploy/prod` か `.wrangler/prod`）

補足:

- 設定内の `main` / `assets.directory` / `migrations_dir` は **設定ファイルからの相対パス**です。解決版を別の場所（`/tmp` など）に置くと壊れるため、スクリプトが位置を検査します。
- `.wrangler/` は git 管理外です。解決版はコミットしません。
- 手動で解決する場合（スクリプトを使わない場合）:

```bash
mkdir -p .wrangler/prod
cp deploy/prod/config.prod.json .wrangler/prod/config.prod.resolved.json
# エディタで <D1_DATABASE_ID> を実値に置換する（テンプレート本体は編集しない）
```

---

## 4. Migration（D1）

```bash
# 設定の検証と配備で使う成果物を先に作る（dist/ が無い状態での警告を避ける）
pnpm build

pnpm exec wrangler d1 migrations apply dtcp-5d-evm-prod \
  --remote --config .wrangler/prod/config.prod.resolved.json
```

期待: `001_initial.sql` と `002_app_users.sql` が applied と表示される。`--remote` を忘れるとローカル DB に適用されるので注意。

検証:

```bash
pnpm exec wrangler d1 execute dtcp-5d-evm-prod --remote \
  --config .wrangler/prod/config.prod.resolved.json --json \
  --command "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
```

期待: **16 テーブル**（`projects` ほか 14 + `app_users` + `d1_migrations`）。`app_users` が含まれること。

```bash
pnpm exec wrangler d1 execute dtcp-5d-evm-prod --remote \
  --config .wrangler/prod/config.prod.resolved.json --json \
  --command "SELECT name, applied_at FROM d1_migrations ORDER BY id"
```

期待: `001_initial` と `002_app_users` の 2 行。

補足:

- 適用履歴は D1 の **`d1_migrations`** に残ります。Node 版の `schema_migrations` は D1 では空のままです（ADR-PROD-007）。
- Migration は追加型（`CREATE ... IF NOT EXISTS`）です。破壊的変更はこの段階では行いません。
- 失敗した場合、`d1 execute --file` で部分的に流し込まないでください（部分適用の原因）。まず D1 を作り直すか、原因を特定してから承認の上で復旧します。

---

## 5. Cloudflare Access（配備より先）

`evm-app` を保護する **新しいアプリ**を作り、既存グループ `5D EVM Users` を参照するポリシーを付けます。Staging のアプリには触れません。

### 5.1 グループと IdP の確認

```bash
curl -sS "https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT_ID}/access/groups" \
  -H "Authorization: Bearer ${CF_API_TOKEN}" \
  | jq -r '.result[] | select(.name=="5D EVM Users") | [.id,.name,(.include|length)] | @tsv'

curl -sS "https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT_ID}/access/identity_providers" \
  -H "Authorization: Bearer ${CF_API_TOKEN}" \
  | jq -r '.result[] | [.id,.name,.type] | @tsv'
```

期待: グループが 1 件（2 名）、IdP に One-time PIN（`type: onetimepin` など）がある。ID を記録。

### 5.2 アプリの作成

ダッシュボードでも可（Zero Trust → Access controls → Applications → Add an application → Self-hosted）。API で作る場合:

```bash
curl -sS -X POST "https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT_ID}/access/apps" \
  -H "Authorization: Bearer ${CF_API_TOKEN}" \
  -H 'content-type: application/json' \
  --data @- <<'JSON' | tee /tmp/dtcp-prod-access-app.json | jq '{success, id: .result.id, aud: .result.aud, name: .result.name, domain: .result.domain}'
{
  "name": "5D EVM (Production)",
  "type": "self_hosted",
  "domain": "evm-app.mirai-dx-platform.com",
  "session_duration": "24h",
  "allowed_idps": ["<ONE_TIME_PIN_IDP_ID>"],
  "auto_redirect_to_identity": true,
  "app_launcher_visible": false
}
JSON
```

- `domain` は必須です。複数ドメインが必要になった場合のみ `destinations` を使います（現時点では不要）。
- 応答の `result.id` を `ACCESS_APP_ID`、`result.aud` を `ACCESS_AUD` に設定します。

```bash
export ACCESS_APP_ID='<result.id>'
export ACCESS_AUD='<result.aud>'
```

### 5.3 ポリシー（2 名のみ許可）

```bash
curl -sS -X POST "https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT_ID}/access/apps/${ACCESS_APP_ID}/policies" \
  -H "Authorization: Bearer ${CF_API_TOKEN}" \
  -H 'content-type: application/json' \
  --data @- <<'JSON' | jq '{success, id: .result.id, name: .result.name, decision: .result.decision}'
{
  "name": "Allow 5D EVM users",
  "decision": "allow",
  "include": [{ "group": { "id": "<ACCESS_GROUP_ID>" } }]
}
JSON
```

期待: `success: true`。これでグループの 2 名だけが通る。

### 5.4 任意: 自動スモーク用のサービストークン

自動スモークを CI や手元で回す場合のみ作成します。**このトークンは現行実装では admin 相当**（`ACCESS_SERVICE_TOKEN_IDS` に載せた場合）なので、自動化専用に限定します。

```bash
curl -sS -X POST "https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT_ID}/access/service_tokens" \
  -H "Authorization: Bearer ${CF_API_TOKEN}" \
  -H 'content-type: application/json' \
  --data '{"name":"dtcp-5d-evm-prod-smoke","duration":"8760h"}' \
  | tee /tmp/dtcp-prod-service-token.json | jq '{success, id: .result.id, client_id: .result.client_id}'
```

- `client_secret` はこの応答でしか表示されません。パスワードマネージャに保存し、`/tmp` のファイルは削除します。リポジトリ・ログ・チャットに残さない。
- Service Auth ポリシーを追加します（`decision` は `non_identity`）:

```bash
curl -sS -X POST "https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT_ID}/access/apps/${ACCESS_APP_ID}/policies" \
  -H "Authorization: Bearer ${CF_API_TOKEN}" \
  -H 'content-type: application/json' \
  --data '{"name":"Service auth (smoke)","decision":"non_identity","include":[{"service_token":{"token_id":"<SERVICE_TOKEN_ID>"}}]}' \
  | jq '{success, id: .result.id, decision: .result.decision}'
```

- Worker 側の許可リスト（配備するコミットが `ACCESS_SERVICE_TOKEN_IDS` を読む場合のみ）:

```bash
read -rsp 'Service Token Client ID: ' CF_ACCESS_CLIENT_ID; echo
printf '%s' "$CF_ACCESS_CLIENT_ID" \
  | pnpm exec wrangler secret put ACCESS_SERVICE_TOKEN_IDS \
      --config .wrangler/prod/config.prod.resolved.json
```

対応しているかは、配備対象コミットで次を確認します。

```bash
git grep -n 'ACCESS_SERVICE_TOKEN_IDS' -- src || echo '未対応（自動スモークの認証チェックは 401/403 になる。手動 OTP で受入）'
```

> 注意: Service Auth ポリシーを付けた時点で、トークン所持者は Access を通過できます。Worker 側の許可リストが無い場合、アプリは 401（`access_invalid`）で拒否しますが、Access 自体は通過します。トークンの保管とローテーションを厳格にしてください。

---

## 6. Secrets

値は標準入力で渡します（引数・ログ・履歴に残さない）。`printf '%s'` を使い、末尾改行を入れません。

```bash
read -rsp 'ADMIN_EMAIL: ' ADMIN_EMAIL; echo
read -rsp 'USER_EMAIL: ' USER_EMAIL; echo
read -rsp 'ACCESS_TEAM_DOMAIN（例: winter-lake-f4c9.cloudflareaccess.com）: ' ACCESS_TEAM_DOMAIN; echo
read -rsp 'ACCESS_AUD（手順 5.2 の result.aud）: ' ACCESS_AUD; echo

printf '%s' "$ADMIN_EMAIL"          | pnpm exec wrangler secret put ADMIN_EMAIL          --config .wrangler/prod/config.prod.resolved.json
printf '%s' "$USER_EMAIL"           | pnpm exec wrangler secret put USER_EMAIL           --config .wrangler/prod/config.prod.resolved.json
printf '%s' "$ACCESS_TEAM_DOMAIN"   | pnpm exec wrangler secret put ACCESS_TEAM_DOMAIN   --config .wrangler/prod/config.prod.resolved.json
printf '%s' "$ACCESS_AUD"           | pnpm exec wrangler secret put ACCESS_AUD           --config .wrangler/prod/config.prod.resolved.json
```

確認（**名前だけ**を見る。値は表示されない）:

```bash
pnpm exec wrangler secret list --config .wrangler/prod/config.prod.resolved.json --format json \
  | jq -r '.[].name' | sort
```

期待: `ACCESS_AUD` / `ACCESS_TEAM_DOMAIN` / `ADMIN_EMAIL` / `USER_EMAIL`（+ 任意で `ACCESS_SERVICE_TOKEN_IDS`）。

補足:

- 初回の `secret put` は、Worker が無い場合に **下書きの Worker** を自動で作ります（route も assets も無いため公開されません）。
- `ADMIN_EMAIL` と `USER_EMAIL` は別アドレスであること、`ACCESS_TEAM_DOMAIN` は `*.cloudflareaccess.com` 形式、`ACCESS_AUD` は空でないこと。形式が違うと `/api/health` の `configReady` が `false` になります（fail closed）。
- 値の正しさは画面では確認できません。`/api/health` の `configReady=true` と、受入時のロール確認で間接的に確認します。

---

## 7. Worker の配備（custom domain は自動作成）

スクリプトを使う場合:

```bash
bash scripts/deploy-prod.sh
```

手動で行う場合:

```bash
pnpm build

pnpm exec wrangler deploy \
  --config .wrangler/prod/config.prod.resolved.json \
  --var "APP_VERSION:${APP_VERSION}" \
  --var "APP_COMMIT:${APP_COMMIT}" \
  --message "prod ${APP_VERSION} (${APP_COMMIT})"
```

期待:

- `Uploaded` / `Deployed` が表示され、`routes` に `evm-app.mirai-dx-platform.com` が出る。
- custom domain の DNS レコードは Workers が自動作成する（手動で DNS を追加しない）。
- 直後の確認:

```bash
curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' https://evm-app.mirai-dx-platform.com/
```

期待: `302` で `cloudflareaccess.com` へ。TLS 証明書の発行に数分かかる場合がある（その間は 522 など）。

補足:

- スクリプトは配備前に「必須 Secret の存在」「作業ツリーがクリーン」「Worker 名 / route / D1 名」を検査します。`--config` を省略した `wrangler deploy` は Staging を上書きするため、手順でも使いません。
- `APP_VERSION` / `APP_COMMIT` は vars として注入され、`/api/health` の `version` / `commit` で確認できます（配備対象コミットが対応している場合）。
- `workers_dev: false` / `preview_urls: false` のため、`*.workers.dev` とプレビュー URL は無効です。

---

## 8. Seed（架空デモデータ）

条件: `DEMO_MODE=1` かつ admin ロール。初回のみ投入します（再実行しても重複しない）。

方法 A: サービストークン（手順 5.4 の許可リストが設定済みの場合）

```bash
curl -sS -X POST "https://evm-app.mirai-dx-platform.com/api/admin/seed" \
  -H "CF-Access-Client-Id: ${CF_ACCESS_CLIENT_ID}" \
  -H "CF-Access-Client-Secret: ${CF_ACCESS_CLIENT_SECRET}" \
  -H 'content-type: application/json' \
  --data '{}'
```

方法 B: ブラウザで Access ログイン（ADMIN_EMAIL）→ DevTools のコンソールで実行（同一オリジンなので Origin 検査を通る）:

```js
await fetch('/api/admin/seed', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: '{}',
}).then((r) => r.json());
```

期待応答: `{ "seeded": true, "projectId": "proj-demo-5d", "snapshots": 10 }`（既に投入済みなら `seeded: false`）。

検証:

```bash
pnpm exec wrangler d1 execute dtcp-5d-evm-prod --remote \
  --config .wrangler/prod/config.prod.resolved.json --json \
  --command "SELECT (SELECT count(*) FROM projects) AS projects, (SELECT count(*) FROM bim_elements) AS elements, (SELECT count(*) FROM progress_events) AS events, (SELECT count(*) FROM metric_snapshots) AS snapshots, (SELECT count(*) FROM app_users) AS users"
```

期待: `projects=1 / elements=22 / events=20 / snapshots=10 / users=2`。

```bash
pnpm exec wrangler d1 execute dtcp-5d-evm-prod --remote \
  --config .wrangler/prod/config.prod.resolved.json --json \
  --command "SELECT email, role, is_active FROM app_users ORDER BY role"
```

期待: admin 1 名 + user 1 名が有効。メールが Access グループの 2 名と一致すること（**メールは証跡に書かない**。画面で突合し「一致」とだけ記録）。

注意:

- Seed は固定 ID のデモデータを投入します。再実行しても重複しません。
- `reset` は `{ "reset": true, "confirm": "RESET_DEMO" }` が必要で、デモ行を削除します。**本番では原則実行しない**（受入で追加した履歴も消える）。

---

## 9. スモークと配備後チェック

### 9.1 スモーク

```bash
# 未認証ゲートのみ（既定）
node scripts/smoke-prod.mjs

# 認証込み（サービストークンがある場合）
CF_ACCESS_CLIENT_ID='<CLIENT_ID>' \
CF_ACCESS_CLIENT_SECRET='<CLIENT_SECRET>' \
EXPECT_VERSION="$APP_VERSION" \
EXPECT_COMMIT="$APP_COMMIT" \
SMOKE_OUT="docs/evidence/production/$(date +%F)/smoke.json" \
node scripts/smoke-prod.mjs
```

期待: `PROD SMOKE: PASS`、`fail=0`。認証込みなら `pass=9`（`SMOKE_WORKERS_DEV_URL` 指定時は `pass=10`）、ゲートのみなら `pass=2 / skip=2`。

| 症状                              | 原因の候補                                      | 対応                                                    |
| --------------------------------- | ----------------------------------------------- | ------------------------------------------------------- |
| `/` が 200 を返す                 | Access アプリ未作成 / 別ホストに当たっている    | 手順 5 をやり直す。即時ロールバック検討                 |
| `health` が 302                   | トークンが Access で拒否                        | Service Auth ポリシー・Client ID/Secret を確認          |
| `health` が 401 `access_invalid`  | JWT に email が無い（許可リスト未実装のコード） | `ACCESS_SERVICE_TOKEN_IDS` 対応コミットか確認。手動 OTP |
| `me` が 403 `service_not_allowed` | Worker 側の許可リスト未設定                     | Secret `ACCESS_SERVICE_TOKEN_IDS` を設定                |
| `me` が 403 `not_provisioned`     | `app_users` に未登録                            | Seed 実行・メール一致を確認                             |
| `health` の `configReady=false`   | Secret の欠落・形式不正                         | 手順 6 の 4 つを確認                                    |
| `version / commit` 不一致         | `--var` の渡し忘れ / 別コミットのビルド         | 配備をやり直す                                          |

### 9.2 配備後チェック

```bash
# custom domain / TLS / Access
curl -sS -o /dev/null -w '%{http_code} %{redirect_url}\n' https://evm-app.mirai-dx-platform.com/
curl -sSI https://evm-app.mirai-dx-platform.com/ | sed -n '1,12p'

# worker のログ（別ターミナル。Ctrl+C で終了）
pnpm exec wrangler tail dtcp-5d-evm-prod \
  --config .wrangler/prod/config.prod.resolved.json --format pretty

# デプロイ履歴（Version ID を証跡へ）
pnpm exec wrangler deployments list --config .wrangler/prod/config.prod.resolved.json
```

- Cloudflare ダッシュボードで `workers.dev` のサブドメインを確認し、`https://dtcp-5d-evm-prod.<subdomain>.workers.dev` が **404** であることを確認（または `SMOKE_WORKERS_DEV_URL` を指定してスモーク）。
- Workers Logs（Workers & Pages → `dtcp-5d-evm-prod` → Logs）で、リクエストとエラーが出ていることを確認。
- 証跡を保存: 配備出力 / Version ID / スモーク JSON / SQL 結果 / 画面スクリーンショット / Access 設定のスクリーンショット。

---

## 10. ロールバック

### 10.1 判断基準（**架空のデモ値**。運用で見直す）

- `/api/health` が 3 回連続で失敗（5 分以内）
- 5xx 率が 5% を超える状態が 5 分続く
- 権限逸脱（利用者ロールで管理操作ができる、未認証で本文が返る）
- データ破損・Seed の誤実行（reset など）

### 10.2 Worker を戻す

```bash
pnpm exec wrangler deployments list --config .wrangler/prod/config.prod.resolved.json
# 直前に動作していた Version ID を選ぶ
pnpm exec wrangler rollback <VERSION_ID> \
  --config .wrangler/prod/config.prod.resolved.json \
  --message 'rollback: <理由>'
```

- ロールバックは **バージョン単位**です。`--var` で注入した `APP_VERSION` / `APP_COMMIT` も戻ります。
- 戻した後に `/api/health` の `version` / `commit` とスモークを再確認します。
- コードを revert して再配備しても戻せますが、時間がかかり、`--var` の値や成果物の再現を誤る余地があります。復旧は `rollback` を第一選択にします。

### 10.3 D1 を戻す

Migration は追加型なので、アプリのロールバックで足りることが多いです。データを戻す必要がある場合は次の順で検討します。

1. **Time Travel（その場で戻す。破壊的）**

```bash
pnpm exec wrangler d1 time-travel info dtcp-5d-evm-prod
pnpm exec wrangler d1 time-travel restore dtcp-5d-evm-prod \
  --timestamp="2026-12-07T12:00:00Z"
```

- 復旧は**データベースをその場で上書き**します。実行すると「元に戻すための bookmark」が表示されるので、必ず記録します。
- 保持期間: Workers Paid 30 日 / Free 7 日（Cloudflare の D1 Limits、2026-12 時点）。復元は 10 回/10 分の制限あり。

2. **export から新しい D1 に戻す（調査・長期保持向け）**

```bash
pnpm exec wrangler d1 create dtcp-5d-evm-prod-restore-20261207
pnpm exec wrangler d1 execute dtcp-5d-evm-prod-restore-20261207 --remote \
  --file=/path/to/d1-backup-20261207.sql
```

- 新しい D1 を使うには、設定の `database_id` を差し替えて再配備が必要（承認の上で）。
- 既存 DB へ上書きインポートしない（テーブル衝突）。

3. どうしても戻せない場合は、デモデータであることを前提に **Seed で作り直す**（`reset` は `confirm: "RESET_DEMO"` が必要）。実データ運用ではこの選択肢は使わない。

### 10.4 Access / DNS を戻す

- Access アプリの削除・DNS の削除は**撤去時のみ**。順序は「route を外す（設定から `routes` を外して配備）→ Access アプリを削除 → D1 は export 後に削除」。
- 稼働中に Access アプリを削除しない（Worker が公開状態になる）。rollback で古いバージョンに戻す場合も、Access は維持する。

### 10.5 Secrets は戻らない

Secret の値は取得できません。ロールバック時も Secret は現在の値のままです。値を戻す必要がある場合は、パスワードマネージャの控えから再設定します（手順 6）。

---

## 11. やってはいけないこと

1. **`wrangler deploy` を `--config` なしで実行する** — ルートの `wrangler.jsonc`（Staging）を上書きする。
2. **`evm.mirai-dx-platform.com` に route・Access アプリ・DNS を追加する** — D25 本番が稼働中。
3. **Staging の D1（`dtcp-5d-evm-preview`）に `d1 execute` / `d1 delete` を実行する** — データ破壊。
4. **`wrangler.jsonc` / `wrangler.toml` を本番用に書き換える** — Staging の配備設定が壊れる。
5. **`ACCESS_AUD` を設定する前に配備して「直す」** — fail closed で全 API が 401。順序は Access → AUD → Secret → 配備。
6. **Secret の値をコマンドライン引数・CI ログ・チャットに書く** — 値は標準入力のみ。
7. **`workers_dev` / `preview_urls` を有効にする** — Access を迂回する公開経路ができる。
8. **`/api/admin/seed` を `reset` 付きで実行する** — デモ行が消える（受入の履歴も消える）。
9. **`d1 execute` で `DROP` / `DELETE` / `ALTER` を直接実行する** — Migration の履歴と実態がずれる。
10. **Access グループ `5D EVM Users` のメンバーを変える** — Staging のアクセスも変わる。変更は別承認で。
11. **稼働中に Access アプリを削除する** — 未認証で本文が見える状態になる。
12. **スモーク失敗のまま「配備完了」と報告する** — 未実施・失敗は No-Go。受入の判定は [acceptance](./acceptance.md)。

---

## 12. 付録

### 12.1 コマンド早見表

```bash
# 設定解決（配備しない）
bash scripts/deploy-prod.sh --render-only

# ビルド + wrangler の dry-run（アップロードしない）
bash scripts/deploy-prod.sh --dry-run

# 配備 + スモーク
bash scripts/deploy-prod.sh

# スモークのみ
node scripts/smoke-prod.mjs
CF_ACCESS_CLIENT_ID=... CF_ACCESS_CLIENT_SECRET=... node scripts/smoke-prod.mjs

# Migration
pnpm exec wrangler d1 migrations apply dtcp-5d-evm-prod --remote --config .wrangler/prod/config.prod.resolved.json

# 任意の SQL
pnpm exec wrangler d1 execute dtcp-5d-evm-prod --remote --config .wrangler/prod/config.prod.resolved.json --command "SELECT 1"

# バックアップ
pnpm exec wrangler d1 export dtcp-5d-evm-prod --remote --output backups/dtcp-5d-evm-prod-$(date +%F).sql

# ログ
pnpm exec wrangler tail dtcp-5d-evm-prod --config .wrangler/prod/config.prod.resolved.json --format pretty

# ロールバック
pnpm exec wrangler deployments list --config .wrangler/prod/config.prod.resolved.json
pnpm exec wrangler rollback <VERSION_ID> --config .wrangler/prod/config.prod.resolved.json
```

### 12.2 作業記録テンプレート（証跡にコピーして記入）

```text
日時:
承認PR / Y承認日時:
対象コミット:
APP_VERSION / APP_COMMIT:
Worker: dtcp-5d-evm-prod
D1: dtcp-5d-evm-prod / database_id:
Access アプリ: 5D EVM (Production) / app id / aud:
Secrets（名前のみ）: ADMIN_EMAIL, USER_EMAIL, ACCESS_AUD, ACCESS_TEAM_DOMAIN（+任意）
Migration: 001_initial, 002_app_users / 適用日時:
Seed: projectId / snapshots / counts(projects, elements, events, snapshots, users)
スモーク: pass / fail / skip、JSON パス
Version ID（デプロイ）:
判定: Go / No-Go（理由）
作業者 / 確認者:
```

### 12.3 用語

| 用語                | 意味                                                                   |
| ------------------- | ---------------------------------------------------------------------- |
| custom domain       | Workers のカスタムドメイン。DNS レコードを Workers が自動作成する      |
| AUD                 | Access アプリの Application Audience タグ。JWT の `aud` と照合する     |
| Service Token       | ブラウザログイン無しで Access を通るための資格情報（Client ID/Secret） |
| fail closed         | 設定不足時に「拒否」へ倒すこと（本アプリは 401）                       |
| Time Travel         | D1 の任意時点復元。常時有効（Paid 30 日 / Free 7 日）                  |
| `d1_migrations`     | `wrangler d1 migrations apply` の適用履歴テーブル                      |
| `schema_migrations` | Node/PostgreSQL 側の適用履歴。D1 本番では使わない                      |
