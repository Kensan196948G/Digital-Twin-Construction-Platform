# D25 本番に Cloudflare Access を適用する計画（Approval PR）

状態: **適用済み（2026-12-07、#29 の承認後）**。Access アプリ id: `d151200e-bfe7-4e85-b76e-8b6eacedf434`（識別子であり秘密ではない）。rollback は §5。
対象: `https://evm.mirai-dx-platform.com`（Worker `dtcp-d25`、第1段階の単一HTML）と、同じアプリを配信する `workers.dev` 経路

## 1. 現状（2026-12-07 に Cloudflare API と HTTP で実測）

- 本番は認証なしで公開されている（`evm` が HTTP 200、`version.json` の commit は `7a256f8`）。通信なし・架空データのみ。
- **Access を経由しない経路が2つある**。Worker `dtcp-d25` と、Staging の Worker `dtcp-d25-stg` は、どちらも `workers.dev` のサブドメインとプレビュー URL が有効（`enabled: true` / `previews_enabled: true`）で、未認証で同じアプリが返る。原因は `deploy/d25/wrangler.jsonc` の `workers_dev: true`（Staging は同様の設定で配備）。`evm` にだけ Access を付けても、この経路が残る。
- EVM 関連の Access アプリは `5D EVM (MVP/Staging)`（`evm-stg`、self_hosted、24h、`allowed_idps` 1件、`auto_redirect_to_identity: true`、`http_only_cookie_attribute: true`、`app_launcher_visible: false`）の1件のみ（アカウント全体の Access アプリは100件を超える）。本番 `evm` には Access アプリがない。
- Access グループ `5D EVM Users`（id `8208b418-6882-48a6-befc-7d41640845b2`）が既にあり、Staging のポリシー `Allow 5D EVM users`（allow、`reusable: false`）が参照している。

## 2. 変更内容（承認後に実施。この順序）

1. **Access アプリを新規作成**する。
   - 名前: `5D EVM (Production Initial)`、種別: `self_hosted`、ドメイン: `evm.mirai-dx-platform.com`
   - Staging と同じ設定: セッション 24h、`auto_redirect_to_identity: true`、`allowed_idps` は Staging と同じ1件、`http_only_cookie_attribute: true`、`app_launcher_visible: false`
   - ポリシー: Staging のポリシーは `reusable: false` で付け替えられないため、**同じ include（グループ `5D EVM Users`）を持つ新しいインラインポリシー**を allow で作る。他のポリシーは追加しない（既定は拒否）。
   - 作成時に返る **app id を記録**する（rollback で使う）。
2. **`workers.dev` 経路を閉じる**（API。`POST /accounts/{id}/workers/scripts/{name}/subdomain` に `{"enabled": false, "previews_enabled": false}`。Cloudflare の API 仕様で確認済み。対象は `dtcp-d25` と `dtcp-d25-stg`）。**この手順は API の切替えのみで、Worker の再配備はしない**（本番は `7a256f8` のまま。コードは変わらない）。適用前に、これらの Worker に他の custom domain・route が紐づいていないかを一覧で確認する（`workers/domains`、zone の `workers/routes`）。
3. **再配備で経路が開き直らないよう、`deploy/d25/wrangler.jsonc` を `workers_dev: false` と `preview_urls: false` に変更**する（この PR に含む。ファイルの変更だけで、反映は次の再配備から）。**Staging `dtcp-d25-stg` の配備設定はリポジトリにない**ため、Staging を再配備する場合は、同じ `workers_dev: false` / `preview_urls: false` を指定した設定で行う（既定値のままだと `workers.dev` が有効に戻る）。**#29 より前の commit を再配備する場合も、`workers_dev: true` が再送されて経路が開き直る**ため、配備後のスモークに§4 の 2（`workers.dev` ホストの到達不能）を必ず含める。
4. 次は**変更しない**: DNS、Worker の custom domain、Worker のコード、グループの構成員、既存の Access アプリ（`evm-stg`）。
5. 適用後に `docs/deployment-d25.md` とリポジトリの記述（認証なし）を「Access で限定」に更新する（別PR・通常PR）。

## 3. 影響

- 利用者は Access のログイン（One-time PIN 等）を通る必要がある。グループ外の人は閲覧できなくなる。
- `workers.dev` の URL（本番・Staging とも）は使えなくなる。Staging の確認は `evm-stg`（旧MVP用）ではなく、必要なら別途の手順（Access を付けた URL）で行う。
- 配備後の smoke（`/version.json` の commit 照合）は未認証だと Access のログインへ 302 になる。手順は「302 で Access ログインへ転送されること」と「ログイン後の画面」を確認する形に変える。Service Token は今回作らない（必要なら別の承認PR）。
- データ・DB・ソースコードへの影響はない。第1段階はブラウザ内保存のみ。

## 4. 適用後の確認

1. 未認証 `GET https://evm.mirai-dx-platform.com/` が `302` で `winter-lake-f4c9.cloudflareaccess.com` のログインへ転送される。
2. **`GET /accounts/{id}/workers/scripts/{name}/subdomain` が両 Worker で `enabled: false`・`previews_enabled: false` を返し、未認証で `workers.dev` ホストが到達不能（接続拒否・404 等）であり、アプリ本体（`/version.json`）が返らない**。
3. グループ内のアカウントでログイン後、SCR-01〜08 と SCR-02 の3D・WebM が従来どおり動く（実ブラウザ）。
4. `evm-stg` の既存 Access に変化がない。

## 5. rollback

- Access アプリ: 作成時に記録した **app id** で削除する（名前では削除しない）。公開状態（認証なし）に戻る。
- `workers.dev` 経路: 同じ `POST` で `enabled: true`、`previews_enabled: true` に戻す。リポジトリの `deploy/d25/wrangler.jsonc` は、戻す場合のみ `workers_dev: true` と `preview_urls: true` に直して再配備する。
- DNS・Worker のコードは変更していないため、他の復旧は不要。所要は Cloudflare API またはダッシュボードでの数操作。

## 6. 未確認の事項

- グループ `5D EVM Users` の構成員の件数と内容は、この文書の作成時に API の権限で確認できる場合とできない場合がある。適用前に、構成員が意図した利用者だけであることをあなたが確認する（実値はこのリポジトリに書かない）。

## 7. 承認条件

高リスク変更（外部公開範囲・認証方式）に当たるため、ユーザーの明示的な承認後にだけ適用する。承認前は何も適用しない。
