#!/usr/bin/env bash
# 5D EVM サーバ版（Hono + D1）の「本番」配備スクリプト。
#
#   設定解決 → 事前確認 → ビルド → wrangler deploy → 本番スモーク
#
# 前提・安全策:
#   - ルートの wrangler.jsonc は Staging 用。本番は必ず deploy/prod/config.prod.json を使う。
#   - Cloudflare Access（evm-app.mirai-dx-platform.com）を先に用意してあること。
#   - 秘密値はこのスクリプトに渡さない。Secrets は wrangler secret put で別途設定する。
#   - 実行は本番変更の承認後。詳細は docs/production/deployment.md。
#   - スモーク失敗時も自動ロールバックはしない（判断は人間が行う）。
#
# 使い方:
#   export APP_VERSION='1.0.0'
#   export APP_COMMIT="$(git rev-parse --short HEAD)"
#   export PROD_D1_DATABASE_ID='<D1_DATABASE_ID>'   # テンプレートがプレースホルダのときだけ必須
#
#   bash scripts/deploy-prod.sh --render-only   # 設定の解決と検査だけ（配備しない）
#   bash scripts/deploy-prod.sh --dry-run       # ビルド + wrangler の dry-run（アップロードしない）
#   bash scripts/deploy-prod.sh                 # 配備 + スモーク
#
# 主な環境変数（すべて秘密値ではない）:
#   APP_VERSION / APP_COMMIT        vars として注入する版数・コミット（必須）
#   PROD_D1_DATABASE_ID             本番 D1 の database_id（テンプレートが未解決のとき必須）
#   PROD_CONFIG                     設定テンプレートのパス（既定: deploy/prod/config.prod.json）
#   PROD_RESOLVED_CONFIG            解決版の出力先（既定: .wrangler/prod/config.prod.resolved.json）
#   SMOKE_BASE_URL                  スモークの対象（既定: https://evm-app.mirai-dx-platform.com）
#   SMOKE_OUT                       スモークの JSON 証跡の出力先（任意）
#   ALLOW_DIRTY=1                   作業ツリーが汚れていても配備する（非推奨）
#
# 秘密値（任意）: CF_ACCESS_CLIENT_ID / CF_ACCESS_CLIENT_SECRET はスモークにだけ使う。
#   このスクリプトは値を表示しない（子プロセスへは環境変数として渡すだけ）。

set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/.."

readonly WORKER_NAME='dtcp-5d-evm-prod'
readonly PROD_HOST='evm-app.mirai-dx-platform.com'
readonly REQUIRED_SECRETS=(ADMIN_EMAIL USER_EMAIL ACCESS_AUD ACCESS_TEAM_DOMAIN)
readonly OPTIONAL_SECRETS=(ACCESS_SERVICE_TOKEN_IDS)

TEMPLATE_CONFIG="${PROD_CONFIG:-deploy/prod/config.prod.json}"
RESOLVED_CONFIG="${PROD_RESOLVED_CONFIG:-.wrangler/prod/config.prod.resolved.json}"
SMOKE_BASE_URL="${SMOKE_BASE_URL:-https://${PROD_HOST}}"
SMOKE_OUT="${SMOKE_OUT:-}"

DRY_RUN=0
RENDER_ONLY=0
SKIP_SMOKE=0

usage() {
  sed -n '2,32p' "$0" | sed 's/^# \{0,1\}//'
}

fail() {
  printf 'ERROR: %s\n' "$*" >&2
  exit 1
}

step() {
  printf '\n==> %s\n' "$*"
}

info() {
  printf '    %s\n' "$*"
}

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || fail "コマンドが見つかりません: $1"
}

require_env() {
  local name="$1"
  local hint="${2:-}"
  if [[ -z "${!name:-}" ]]; then
    fail "環境変数 ${name} が未設定です${hint:+（${hint}）}"
  fi
}

while (($# > 0)); do
  case "$1" in
    --dry-run)
      DRY_RUN=1
      ;;
    --render-only)
      RENDER_ONLY=1
      DRY_RUN=1
      ;;
    --skip-smoke)
      SKIP_SMOKE=1
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      fail "不明な引数です: $1（--help を参照）"
      ;;
  esac
  shift
done

step '1/7 事前確認'
require_cmd pnpm
require_cmd node
require_cmd git

case "$TEMPLATE_CONFIG" in
  wrangler.jsonc | ./wrangler.jsonc | wrangler.toml | ./wrangler.toml)
    fail 'ルートの wrangler 設定は Staging 用です。PROD_CONFIG=deploy/prod/config.prod.json を指定してください'
    ;;
esac
[[ -f "$TEMPLATE_CONFIG" ]] || fail "設定テンプレートが見つかりません: $TEMPLATE_CONFIG"

require_env APP_VERSION '例: 1.0.0'
require_env APP_COMMIT '例: git rev-parse --short HEAD'
[[ "$APP_VERSION" =~ ^[0-9A-Za-z._+-]{1,64}$ ]] ||
  fail "APP_VERSION に使える文字は英数字と . _ + - のみ（64文字以内）です"
[[ "$APP_COMMIT" =~ ^[0-9a-f]{7,40}$ ]] ||
  fail 'APP_COMMIT は 7〜40桁の小文字16進です（git rev-parse --short HEAD の出力）'

if ((DRY_RUN == 0)); then
  if [[ -n "$(git status --porcelain)" && "${ALLOW_DIRTY:-0}" != '1' ]]; then
    printf '%s\n' 'ERROR: 作業ツリーに未コミットの変更があります。配備はマージ済みコミットから行ってください。' >&2
    printf '%s\n' '       意図的に続行する場合のみ ALLOW_DIRTY=1 を付けてください（証跡に残してください）。' >&2
    git status --short >&2
    exit 1
  fi
  if [[ -z "${CLOUDFLARE_API_TOKEN:-}" ]]; then
    info 'CLOUDFLARE_API_TOKEN は未設定です（wrangler のログイン状態を使用します）'
  else
    info 'CLOUDFLARE_API_TOKEN を使用します（値は表示しません）'
  fi
  pnpm exec wrangler whoami >/dev/null 2>&1 ||
    fail 'wrangler が未認証です。wrangler login か CLOUDFLARE_API_TOKEN を設定してください'
fi

step '2/7 本番設定の解決と検査'
HAS_PLACEHOLDER=0
if grep -q '<D1_DATABASE_ID>' "$TEMPLATE_CONFIG"; then
  HAS_PLACEHOLDER=1
  require_env PROD_D1_DATABASE_ID 'Cloudflare の D1 作成時に表示される database_id（UUID）'
  [[ "$PROD_D1_DATABASE_ID" =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]] ||
    fail 'PROD_D1_DATABASE_ID が UUID 形式ではありません'
else
  RESOLVED_CONFIG="$TEMPLATE_CONFIG"
  info "テンプレートは解決済みのため、そのまま --config に渡します: ${TEMPLATE_CONFIG}"
fi

mkdir -p "$(dirname "$RESOLVED_CONFIG")"

# 設定内の main / assets / migrations_dir は「設定ファイルからの相対パス」。
# 解決版をリポジトリ直下から2階層の位置（deploy/prod か .wrangler/prod）に置かないと壊れるため、位置を検査する。
if [[ "$RESOLVED_CONFIG" != "$TEMPLATE_CONFIG" ]]; then
  resolved_parent="$(cd "$(dirname "$RESOLVED_CONFIG")" && cd ../.. && pwd)"
  if [[ "$resolved_parent" != "$PWD" ]]; then
    fail "解決版の出力先はリポジトリ直下から2階層の位置にしてください（例: .wrangler/prod/config.prod.resolved.json）: ${RESOLVED_CONFIG}"
  fi
fi

node --input-type=module - "$TEMPLATE_CONFIG" "$RESOLVED_CONFIG" "$HAS_PLACEHOLDER" <<'NODE'
import { readFileSync, writeFileSync } from 'node:fs';

const [templatePath, resolvedPath, hasPlaceholderRaw] = process.argv.slice(2);
const hasPlaceholder = hasPlaceholderRaw === '1';
const expected = {
  worker: 'dtcp-5d-evm-prod',
  host: 'evm-app.mirai-dx-platform.com',
  d1: 'dtcp-5d-evm-prod',
};

function fail(message) {
  console.error(`ERROR: ${message}`);
  process.exit(1);
}

let config;
try {
  config = JSON.parse(readFileSync(templatePath, 'utf8'));
} catch (error) {
  fail(`設定テンプレートを JSON として読めません（${templatePath}）: ${error.message}`);
}

// 秘密値を設定ファイルへ混ぜていないか（Secret に置くべき名前の検出）。
const raw = readFileSync(templatePath, 'utf8');
for (const name of ['ADMIN_EMAIL', 'USER_EMAIL', 'ACCESS_AUD', 'ACCESS_TEAM_DOMAIN']) {
  if (raw.includes(`"${name}"`)) fail(`${name} は Secrets で設定します。設定ファイルに書かないでください`);
}

if (config.name !== expected.worker) fail(`Worker 名が ${expected.worker} ではありません（${config.name}）`);
if (config.main !== '../../dist/worker.js') fail('main は ../../dist/worker.js を指定してください');
if (config.workers_dev !== false) fail('workers_dev は false（Access を迂回させない）');
if (config.preview_urls !== false) fail('preview_urls は false（Access を迂回させない）');
const assets = config.assets ?? {};
if (assets.binding !== 'ASSETS' || assets.directory !== '../../dist/client') {
  fail('assets は binding=ASSETS / directory=../../dist/client を指定してください');
}
if (!Array.isArray(assets.run_worker_first) || !assets.run_worker_first.includes('/api/*')) {
  fail('assets.run_worker_first に /api/* を含めてください');
}
const route = Array.isArray(config.routes) ? config.routes[0] : undefined;
if (!route || route.pattern !== expected.host || route.custom_domain !== true) {
  fail(`routes は ${expected.host}（custom_domain: true）1件だけにしてください`);
}
const database = Array.isArray(config.d1_databases) ? config.d1_databases[0] : undefined;
if (!database || database.binding !== 'DB' || database.database_name !== expected.d1) {
  fail(`d1_databases は binding=DB / database_name=${expected.d1} にしてください`);
}
const vars = config.vars ?? {};
if (vars.APP_ENV !== 'production') fail('vars.APP_ENV は production にしてください');
if (vars.AUTH_MODE !== 'access') fail('vars.AUTH_MODE は access にしてください（本番はパスワード認証を使わない）');

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
if (database.database_id === '<D1_DATABASE_ID>') {
  if (!hasPlaceholder) fail('database_id がプレースホルダのままですが、解決モードではありません');
  const id = (process.env.PROD_D1_DATABASE_ID ?? '').trim();
  if (!uuidPattern.test(id)) fail('PROD_D1_DATABASE_ID が UUID 形式ではありません');
  database.database_id = id;
} else if (!uuidPattern.test(String(database.database_id))) {
  fail('database_id が UUID 形式ではありません（D1 の作成結果を確認してください）');
}

// 解決済みの設定と環境変数が食い違う場合は、設定側を使うことを明示する（黙って無視しない）。
const envDatabaseId = (process.env.PROD_D1_DATABASE_ID ?? '').trim();
if (envDatabaseId && envDatabaseId !== database.database_id) {
  console.warn(
    `WARN: PROD_D1_DATABASE_ID は設定の database_id と異なります。設定側を優先します（${database.database_id}）`,
  );
}

if (resolvedPath !== templatePath) {
  writeFileSync(resolvedPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
}

console.log(
  JSON.stringify(
    {
      worker: config.name,
      host: route.pattern,
      d1: database.database_name,
      databaseId: database.database_id,
      config: resolvedPath,
      written: resolvedPath !== templatePath,
    },
    null,
    2,
  ),
);
NODE

info "使用する設定: ${RESOLVED_CONFIG}"

if ((RENDER_ONLY == 1)); then
  step '完了（--render-only）'
  info '設定の解決と検査だけを行いました。配備はしていません。'
  info '次: bash scripts/deploy-prod.sh --dry-run'
  exit 0
fi

step '3/7 ビルド'
pnpm build
[[ -s 'dist/worker.js' ]] || fail 'dist/worker.js が生成されていません（pnpm build の失敗）'
[[ -s 'dist/client/index.html' ]] || fail 'dist/client/index.html が生成されていません（pnpm build の失敗）'
info "dist/worker.js $(wc -c < dist/worker.js) bytes / dist/client/index.html あり"

if ((DRY_RUN == 0)); then
  step '4/7 Secrets の存在確認（値は読まない・表示しない）'
  secret_list_json=''
  if ! secret_list_json="$(pnpm exec wrangler secret list --config "$RESOLVED_CONFIG" --format json 2>/dev/null)"; then
    fail 'Secrets を取得できませんでした。Worker が未作成か wrangler が未認証です。先に docs/production/deployment.md §Secrets を実施してください'
  fi
  missing=()
  for name in "${REQUIRED_SECRETS[@]}"; do
    if ! grep -q "\"${name}\"" <<<"$secret_list_json"; then
      missing+=("$name")
    fi
  done
  if ((${#missing[@]} > 0)); then
    fail "必須 Secret が未設定です: ${missing[*]}（docs/production/deployment.md §Secrets を参照）"
  fi
  info "必須 Secret を確認: ${REQUIRED_SECRETS[*]}"
  for name in "${OPTIONAL_SECRETS[@]}"; do
    if grep -q "\"${name}\"" <<<"$secret_list_json"; then
      info "任意 Secret を確認: ${name}"
    else
      info "任意 Secret なし: ${name}（自動スモークの認証チェックは 401/403 になります）"
    fi
  done
else
  step '4/7 Secrets の存在確認（dry-run のためスキップ）'
fi

step '5/7 wrangler deploy'
# --config には本番設定を明示する。既定は deploy/prod/config.prod.json（テンプレート）。
# テンプレートに <D1_DATABASE_ID> が残っている場合だけ、解決版（.wrangler/prod/...）を指す。
deploy_args=(deploy --config "$RESOLVED_CONFIG")
deploy_args+=(--var "APP_VERSION:${APP_VERSION}" --var "APP_COMMIT:${APP_COMMIT}")
deploy_args+=(--message "prod ${APP_VERSION} (${APP_COMMIT})")
if ((DRY_RUN == 1)); then
  deploy_args+=(--dry-run)
  info 'dry-run のためアップロードしません（ルート検証で Cloudflare API を参照する場合があります）'
fi
info "pnpm exec wrangler ${deploy_args[*]}"
pnpm exec wrangler "${deploy_args[@]}"

if ((DRY_RUN == 1)); then
  step '完了（--dry-run）'
  info '配備はしていません。実配備は bash scripts/deploy-prod.sh（承認後）'
  exit 0
fi

step '6/7 配備結果（証跡）'
info "Worker: ${WORKER_NAME} / URL: https://${PROD_HOST} / version: ${APP_VERSION} / commit: ${APP_COMMIT}"
info '最新デプロイ（Version ID を証跡に記録してください）:'
pnpm exec wrangler deployments list --config "$RESOLVED_CONFIG" 2>/dev/null | sed -n '1,20p' || true

step '7/7 本番スモーク'
if ((SKIP_SMOKE == 1)); then
  printf 'WARN: スモークをスキップしました。受入未実施のため No-Go として扱ってください。\n' >&2
elif ((DRY_RUN == 1)); then
  info 'dry-run のためスモークは行いません'
else
  smoke_args=(scripts/smoke-prod.mjs)
  if [[ -n "$SMOKE_OUT" ]]; then
    smoke_args+=(--out "$SMOKE_OUT")
  fi
  info "PROD_BASE_URL=${SMOKE_BASE_URL} EXPECT_VERSION=${APP_VERSION} EXPECT_COMMIT=${APP_COMMIT}"
  if [[ -z "${CF_ACCESS_CLIENT_ID:-}" || -z "${CF_ACCESS_CLIENT_SECRET:-}" ]]; then
    info 'Access サービストークンが未設定のため、未認証ゲートのみ確認します（認証済み確認は手動 OTP で実施）'
  fi
  if ! EXPECT_VERSION="$APP_VERSION" EXPECT_COMMIT="$APP_COMMIT" PROD_BASE_URL="$SMOKE_BASE_URL" \
    node "${smoke_args[@]}"; then
    printf '%s\n' 'ERROR: 配備後のスモークに失敗しました。自動ロールバックは行いません。' >&2
    printf '%s\n' '       docs/production/deployment.md §ロールバック と docs/production/acceptance.md を参照してください。' >&2
    exit 1
  fi
fi

step '配備完了'
info "https://${PROD_HOST}"
info "ロールバック: pnpm exec wrangler rollback <version-id> --config ${RESOLVED_CONFIG}"
info '受入: docs/production/acceptance.md（未実施を成功として扱わない）'
