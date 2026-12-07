# AGENTS.md — Digital-Twin-Construction-Platform

このリポジトリで作業するAIエージェント・人向けのプロジェクト固有ルール。
全体方針は `/etc/claude-code/CLAUDE.md`（グローバル自律開発ポリシー）に従う。

## 目的

Drawing-to-5D（仮称）: 2D図面・工程表・実行予算から、4D（工程）と5D（出来高・原価）までを一続きで扱う。
2026-12-07 の仕様変更により、仕様の正本は `docs/spec/`（要件定義書・詳細設計仕様書・UI設計書）。
第1段階は「ブラウザだけ・通信なし・単一HTML」のPoC。従来のサーバ構成（Hono・DB・Access）は第2段階の参考として `docs/legacy-mvp/` と既存コードに残す。

## 最初に読む

1. `docs/spec/README.md`（文書一覧・実装の段階PR）
2. `docs/spec/D25-REQ-001_requirements_V1.0.html`（要件・受入基準）
   - `docs/spec/D25-BD-001_basic-design_V1.0.html`（基本設計: 構成・方式）
3. `docs/spec/D25-DD-001_detailed-design_V1.0.html`（スキーマ・計算・状態遷移）
4. `docs/spec/D25-UI-001_ui-design_V1.0.html`（画面・トークン）
5. `README.md` / `docs/legacy-mvp/`（旧MVP。第2段階の参考）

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
- 本番環境・本番DNS・custom domain・課金プラン変更は、承認PR（ユーザーのY/N）を経たものだけ行う。例外として、D25 第1段階（通信なしの単一HTML）は承認PR #21 のY承認（2026-12-07）により、Worker `dtcp-d25` を `https://evm.mirai-dx-platform.com` で公開している（手順は `docs/deployment-d25.md`）。旧MVP（Hono・DB・認証）の本番化は対象外でPreviewのみ。
- UIを変更する場合は `docs/design/README.md` の承認状態を確認し、実画面との差異を記録する。
- コミットは Conventional Commits。mainへ直接pushしない。

## 完了条件

`docs/spec/` の要件定義書の受入基準と `docs/test.md` の検証を満たすこと。未実施を成功として報告しない。
