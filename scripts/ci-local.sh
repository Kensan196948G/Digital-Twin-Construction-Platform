#!/usr/bin/env bash
# CIがハーネスポリシーで作成できない間の、ローカル品質ゲート。
# TEST_DATABASE_URL は必須（未設定のまま成功扱いにしない）。
set -euo pipefail

cd "$(dirname "$0")/.."

if [[ -z "${TEST_DATABASE_URL:-}" ]]; then
  echo "ERROR: TEST_DATABASE_URL が未設定です（例: postgresql:///dtcp_test?host=/var/run/postgresql）" >&2
  exit 1
fi

echo "==> format"
pnpm format:check
echo "==> lint"
pnpm lint
echo "==> typecheck"
pnpm typecheck
echo "==> unit"
pnpm test:unit
echo "==> integration (PostgreSQL + SQLite)"
pnpm test:integration
echo "==> build"
pnpm build
echo "==> secret scan"
pnpm secret:scan
echo "==> local quality gate: PASS"
