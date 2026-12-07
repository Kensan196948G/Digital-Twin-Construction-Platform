# Drawing-to-5D（D25）第1段階 配備手順（Approval PR）

D25 は通信なしの単一HTML（`pnpm build:d25`）。サーバ・DB・認証・秘密情報を持たず、データは利用者の端末（IndexedDB）にだけ保存される。

## 環境

| 環境    | Worker名       | URL                                                  | 状態                                         |
| ------- | -------------- | ---------------------------------------------------- | -------------------------------------------- |
| Staging | `dtcp-d25-stg` | `workers.dev` は閉鎖済み（2026-12-07）               | 構築・検証済み（commit cf6102f）             |
| 本番    | `dtcp-d25`     | `https://evm.mirai-dx-platform.com`（custom domain） | 稼働中（commit 7a256f8、#21 の承認後に接続） |

## 承認された変更（#21 で承認済み。高リスク: 公開DNS・custom domain・外部公開範囲）

1. Cloudflare Worker `dtcp-d25` の作成と、`evm.mirai-dx-platform.com` の custom domain 接続（`deploy/d25/wrangler.jsonc`）。Zone `mirai-dx-platform.com`（active）。DNSレコードはWorkersのcustom domain機能が自動作成する。
2. 公開範囲: 当初は **インターネットに公開（認証なし）**。2026-12-07 に Cloudflare Access（アプリ `5D EVM (Production Initial)`、グループ `5D EVM Users` のみ許可）で限定し、`workers.dev` 経路も閉鎖した（#29 の承認）。ただし通信なし（CSP `connect-src 'none'`）で、同梱データは架空のデモのみ。利用者が読み込んだ図面・工程表・予算は端末の外へ出ない。
3. 既存の `evm-stg.mirai-dx-platform.com`（旧MVP `dtcp-5d-evm-preview`）には触れない。

## 前提の確認（2026-12-07）

- `evm.mirai-dx-platform.com` に既存のDNSレコード・Workerドメインなし（衝突なし）。
- Staging で commit・CSP・3D描画・WebM書き出しを確認済み。

## 手順（#21 の承認後に実施済み。再配備時も同じ）

1. main の commit `<SHA>` をチェックアウトし、`D25_BUILD_COMMIT=<SHA> pnpm build:d25`
2. 成果物を一時ディレクトリへコピーして `wrangler deploy --config deploy/d25/wrangler.jsonc` 相当で配備（リポジトリ直下のフレームワーク自動検出を避ける）
3. 本番スモーク: `/version.json` の commit 一致、CSP等のヘッダ、3D描画、WebM書き出し、CSP違反0件
4. 異常時はロールバック（下記）

## ロールバック

- 直前のWorkerバージョンへ `wrangler rollback`（初回配備は前版がないため、custom domain の切り離し＋Worker削除で復旧。DNSは自動作成分のみ）。
- データの移行・削除はない（端末内保存のみ）。

## 残課題

- Access は適用済み（2026-12-07）。適用後の未認証アクセスは `302`（Access ログイン）、`workers.dev` ホストは `404`。ログイン後の画面確認は利用者による実ブラウザ確認が必要（One-time PIN）。
- 再配備時は `deploy/d25/wrangler.jsonc`（`workers_dev:false`・`preview_urls:false`）を使う。Staging の設定はリポジトリにないため、同じ指定を必ず付ける。
- 配備後のスモークは未認証だと 302 になる。Service Token は未作成。
