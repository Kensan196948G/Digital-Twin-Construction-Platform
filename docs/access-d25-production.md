# D25 本番に Cloudflare Access を適用する計画（Approval PR）

状態: **提案（未承認・未適用）** / 2026-12-07
対象: `https://evm.mirai-dx-platform.com`（Worker `dtcp-d25`、第1段階の単一HTML）

## 1. 現状（2026-12-07 に Cloudflare API と HTTP で実測）

- 本番は認証なしで公開されている（HTTP 200、`version.json` の commit は `7a256f8`）。通信なし・架空データのみ。
- Access アプリは `5D EVM (MVP/Staging)`（`evm-stg`、self_hosted、セッション24h）の1件のみ。本番 `evm` には Access アプリがない。
- Access グループ `5D EVM Users`（id `8208b418-6882-48a6-befc-7d41640845b2`、include 2件）が既にあり、ステージングのポリシー `Allow 5D EVM users`（allow）が使っている。

## 2. 変更内容（承認後に1回だけ実施）

1. Access アプリを新規作成する。
   - 名前: `5D EVM (Production Initial)`、種別: `self_hosted`、ドメイン: `evm.mirai-dx-platform.com`
   - セッション: 24h（ステージングと同じ）
   - ポリシー: `Allow 5D EVM users`（allow、include = グループ `5D EVM Users`）。他のポリシーは追加しない（既定は拒否）。
2. 次は**変更しない**: DNS、Worker の custom domain、Worker のコード・設定、グループの構成員、既存の Access アプリ。
3. 適用後に `docs/deployment-d25.md` とリポジトリの記述（認証なし）を「Access で限定」に更新する（別PR・通常PR）。

## 3. 影響

- 利用者は Access のログイン（One-time PIN 等）を通る必要がある。グループ外の人は閲覧できなくなる。
- 配備後の smoke（`/version.json` の commit 照合）は未認証だと Access のログインへ 302 になる。手順は「302 で Access ログインへ転送されること」と「ログイン後の画面」を確認する形に変える。Service Token を使う場合は別途の承認が必要（今回は作らない）。
- データ・DB・ソースコードへの影響はない。第1段階はブラウザ内保存のみ。

## 4. 適用後の確認

1. 未認証 `GET https://evm.mirai-dx-platform.com/` が `302` で `winter-lake-f4c9.cloudflareaccess.com` のログインへ転送される。
2. グループ内のアカウントでログイン後、SCR-01〜08 と SCR-02 の3D・WebM が従来どおり動く（実ブラウザ）。
3. `evm-stg` の既存 Access に変化がない。

## 5. rollback

- 作成した Access アプリ `5D EVM (Production Initial)` を削除する。公開状態（認証なし）に即時に戻る。DNS・Worker は変更していないため他の復旧は不要。
- 所要: Cloudflare API または ダッシュボードで1操作。

## 6. 承認条件

高リスク変更（外部公開範囲・認証方式）に当たるため、ユーザーの明示的な承認後にだけ適用する。承認前は何も適用しない。
