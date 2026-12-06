# AGENTS.md — Digital-Twin-Construction-Platform

このリポジトリで作業するAIエージェント・人向けのプロジェクト固有ルール。
全体方針は `/etc/claude-code/CLAUDE.md`（グローバル自律開発ポリシー）に従う。

## 目的

5D EVM（出来高×原価）の個人利用MVP。主要3フロー（完了確定→EV、ダッシュボード、対策→再ベースライン）を、Cloudflare Previewで操作できる状態にする。

## 最初に読む

1. `README.md`
2. `docs/requirements.md`（MVP範囲・受入条件）
3. `docs/architecture.md`（ADR・計算・セキュリティ）
4. `docs/database.md` / `docs/api.md`
5. `docs/design/README.md`（UI設計の承認状態）

## 技術構成

- TypeScript / React 19 / Vite
- Hono（Node + Cloudflare Workers）
- PostgreSQL 16（ローカル） / D1（Preview）
- 認証: 単一利用者パスワード + HMAC Cookie

## コマンド

```bash
pnpm typecheck && pnpm lint && pnpm format:check
pnpm test:unit
TEST_DATABASE_URL='postgresql:///dtcp_test?host=/var/run/postgresql' pnpm test:integration
pnpm build
pnpm secret:scan
```

## 規約

- 金額は円の整数、比率は x1000。日付は ISO-8601 文字列。DB型は TEXT / INTEGER のみ。
- SQLは `?` プレースホルダ。PostgreSQL固有構文を追加しない（D1と共通）。
- 計算ロジックは `src/server/domain/evm.ts` の純粋関数に置き、テストを追加する。
- APIのエラーは `{ error: { code, message } }`。日本語で利用者向けメッセージを返す。
- 破壊的DB操作（DROP/TRUNCATE/大量DELETE）はテストDB（名前が `dtcp_test` で始まる）以外で行わない。
- Seedの `--reset` は `ALLOW_DEMO_RESET=1` 必須。デモ行のみ削除する。
- 秘密情報・接続文字列・パスワードをコード、コミット、PR、ログ、ドキュメントに書かない。`.env` はコミットしない。
- 本番環境・本番DNS・custom domain・課金プラン変更は行わない。Previewのみ。
- UIを変更する場合は `docs/design/README.md` の承認状態を確認し、実画面との差異を記録する。
- コミットは Conventional Commits。mainへ直接pushしない。

## 完了条件

`docs/requirements.md` の受入条件と `docs/test.md` の検証を満たすこと。未実施を成功として報告しない。
