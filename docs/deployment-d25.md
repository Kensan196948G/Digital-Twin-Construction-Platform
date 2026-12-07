# Drawing-to-5D（D25）第1段階 配備手順（Approval PR）

D25 は通信なしの単一HTML（`pnpm build:d25`）。サーバ・DB・認証・秘密情報を持たず、データは利用者の端末（IndexedDB）にだけ保存される。

## 環境

| 環境    | Worker名       | URL                                                  | 状態                                         |
| ------- | -------------- | ---------------------------------------------------- | -------------------------------------------- |
| Staging | `dtcp-d25-stg` | `https://dtcp-d25-stg.kensan1969.workers.dev`        | 構築・検証済み（commit cf6102f）             |
| 本番    | `dtcp-d25`     | `https://evm.mirai-dx-platform.com`（custom domain） | 稼働中（commit 7a256f8、#21 の承認後に接続） |

## 承認された変更（#21 で承認済み。高リスク: 公開DNS・custom domain・外部公開範囲）

1. Cloudflare Worker `dtcp-d25` の作成と、`evm.mirai-dx-platform.com` の custom domain 接続（`deploy/d25/wrangler.jsonc`）。Zone `mirai-dx-platform.com`（active）。DNSレコードはWorkersのcustom domain機能が自動作成する。
2. 公開範囲: **インターネットに公開（認証なし）**。ただし通信なし（CSP `connect-src 'none'`）で、同梱データは架空のデモのみ。利用者が読み込んだ図面・工程表・予算は端末の外へ出ない。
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

- 認証なしで公開してよいかの最終判断（本PRの承認事項）。限定したい場合は Cloudflare Access（別Approval PR）を併用する。
- Staging は `*.workers.dev` で公開済み（認証なし・同条件）。
