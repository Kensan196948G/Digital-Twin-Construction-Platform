# テスト

## 1. 実行コマンド

```bash
# 一括（TEST_DATABASE_URL 必須）
TEST_DATABASE_URL='postgresql:///dtcp_test?host=/var/run/postgresql' pnpm ci:local

# 個別
pnpm format:check
pnpm lint
pnpm typecheck
pnpm test:unit
createdb dtcp_test   # 初回のみ
TEST_DATABASE_URL='postgresql:///dtcp_test?host=/var/run/postgresql' pnpm test:integration
pnpm build
pnpm secret:scan
```

CI（`.github/workflows/ci.yml`）は **ハーネスポリシー（DEPLOY=critical=deny）により作成できません**。
代替として `scripts/ci-local.sh`（`pnpm ci:local`）が同じ検査を順に実行し、`TEST_DATABASE_URL` が無い場合は失敗します（未検証を成功扱いにしない）。

## 2. 自動テストの構成

### Unit（`tests/unit/evm.test.ts`, 17件）

- PVの月内日割り、開始前0、非部材予算の時間按分
- EV計上ルール（0/100、50/50、数量比率、マイルストン、ルール版の選択）
- CV/SV/CPI/SPI/EAC3/VAC/TCPIの式
- コミット原価の出来高比率補正
- 承認済みのみEV計上、未承認のカウント
- 部材↔予算の按分率検証（予算項目ごとに合計100%でない場合の検出）
- 判定: 14日未満は計画どおり、14日以上で要注意、0.90未満で要対策、EAC5%超で要対策

### Integration（`tests/integration/`, 46件 = API 36 + Access/JWT 10）

同じシナリオを **PostgreSQL・SQLite・D1アダプタ** の3経路で実行:

1. health / 未認証401
2. 誤パスワード401 / 正パスワードでCookie発行
3. ダッシュボードが構想書の例題に整合（PV 7.50億、CPI 0.905、SPI 0.799、要対策、紐づけ率90%、承認待ち2）
4. 入力エラー（日付形式、0/100工種の着手）
5. 起票→承認でEV +0.25億、再読込後も保持、承認待ち件数の増減
6. 却下はEV不変、二重処理は409
7. 原価追加でAC +0.05億
8. 再ベースラインでv2が有効、月7のPVが0.6→1.0億
9. 対策記録の作成
10. 監査ログに approve / rebaseline / create が残る
11. Seedの冪等性（再実行で重複しない）

### Accessロール（`tests/integration/auth-access.test.ts`, 10件）

`AUTH_MODE=access` で、Access の JWT（署名・iss・aud・期限）を検証し、JWT の email を `app_users` と照合する。ヘッダのメールだけでは401、不正JWT、未登録403、利用者403/管理者200のマトリクス、パスワードログイン無効、ログアウトURLを検証する。

### Browser E2E（`tests/e2e/smoke.mjs`, 25ステップ）

システムChrome + `playwright-core`（headless、1440×980）。実際の画面を操作し、スクリーンショットを `docs/evidence/e2e/` に保存する。

```bash
# 前提: API起動 + Seed済み
E2E_BASE_URL='http://127.0.0.1:8790' E2E_PASSWORD='<demo-password>' pnpm e2e:local
```

操作したフロー:

1. ログイン画面 → 誤パスワードのエラー → 正パスワードでログイン
2. ダッシュボード: 要対策、CPI 0.91、SPI 0.80、チャート表示
3. 完了確定: 部材未選択の入力エラー → 部材・完了日・証跡を入力して起票
4. 承認: pending → approved、トースト表示
5. ダッシュボードへ戻り、EV 5.99億 → 6.24億、**再読込後も保持**
6. 対策記録（原因・対策・期限・決定）
7. 再ベースライン: 7ヶ月目のPVを0.6→1.0億に変更してv2を作成・有効化
8. ダッシュボードの基準がv2に更新
9. 通信エラー: `/api/.../dashboard` をabort → エラーバナーと再試行 → 復帰
10. 監査ログ 5行、部材・予算の紐づけ率90%
11. ブラウザのJSエラーなし

### AccessロールE2E（`tests/e2e/access-roles.mjs`, 4シナリオ）— 履歴（旧ヘッダ方式。JWT方式の現在は `tests/integration/auth-access.test.ts` が正。実環境のロール別確認は承認・Secret設定・再配備の後に実施）

`AUTH_MODE=access` のローカルAPIにヘッダを注入し、次を確認する。

1. 利用者: 管理ナビ（対策・監査）が非表示、承認ボタンが「承認は管理者」
2. 利用者: `/actions` 直接アクセスで「管理者のみ利用できます」
3. 利用者: 完了確定の起票ができる
4. 管理者: 管理ナビと承認ボタンが表示される

### D1アダプタ（`tests/helpers/fake-d1.ts` + 12件）

`node:sqlite` の上に D1 の `prepare / bind / all / run / batch` を実装したフェイクを使い、**`src/server/store/d1.ts` のアダプタ本体**を検証する。SQL方言だけでなく、D1のバインドAPIとバッチ（50件チャンク）の経路をローカルで確認できる。実際のCloudflare D1ランタイムはPreview配備後に確認する。

### Previewスモーク（`scripts/preview-smoke.mjs`, 12チェック）

配備後にPreviewで実行するAPIスモーク。Health / セキュリティヘッダ / ログイン / プロジェクト / ダッシュボード / 紐づけ率 / 静的UI / CSP / 監査ログを確認し、`--mutate` では完了確定→承認→再読込の永続性も確認する。パスワードは出力に含めない。

ローカルでのドライラン（`--mutate`、2026-12-06）: **12/12 PASS**（EV 5.99億→6.24億、再読込後も保持、監査3行）。**Cloudflare Previewでの実行は未実施**。

### 固定レイアウト（`tests/e2e/layout-check.mjs`, 22項目）

1440×900 と 1280×800 の2ビューポートで、ログイン後に全画面・全タブを巡回し、次を検証する。

- `document.documentElement.scrollHeight` がビューポート高以下（ページスクロール0）
- `main` の `scrollHeight` が `clientHeight` 以下（内容のクリップなし）
- `body` の `overflow` が `hidden`
- ダッシュボード4タブ、進捗2タブ、対策3タブ、部材・監査のページ送り
- ブラウザのJSエラーなし

結果: **22/22 PASS**。スクリーンショットは `docs/evidence/ui-fixed/`。

## 3. 実行結果（2026-12-06 時点）

| 検査                            | 結果                               | 証拠                                              |
| ------------------------------- | ---------------------------------- | ------------------------------------------------- |
| `pnpm typecheck`                | ✅ 成功（exit 0）                  | `tsc --noEmit`                                    |
| `pnpm lint`                     | ✅ 0 errors                        | `eslint .`                                        |
| `pnpm format:check`             | ✅ 成功                            | `prettier --check .`                              |
| `pnpm test:unit`                | ✅ 187/187（PR #30 の head）       | vitest                                            |
| `pnpm test:integration`         | ✅ 46/46（API 36 + Access/JWT 10） | vitest                                            |
| `pnpm build`                    | ✅ 成功                            | Vite + esbuild（`dist/client`, `dist/worker.js`） |
| `pnpm secret:scan`              | ✅ 0 findings                      | `scripts/secret-scan.mjs`                         |
| 実ブラウザE2E                   | ✅ 25/25ステップ                   | `tests/e2e/smoke.mjs` / `docs/evidence/e2e/`      |
| AccessロールE2E（旧ヘッダ方式） | 🗄️ 履歴・JWT方式では使用不可       | `tests/e2e/access-roles.mjs` / `12〜14.png`       |
| OpenDesign anti-slop lint       | ✅ 0 findings                      | `lintArtifact`（`docs/design/ui-mockup.html`）    |
| GitHub Actions CI               | ✅ 設定済み（#14）                 | 必須チェック `verify`                             |
| Cloudflare Preview 実動作       | 🚧 未実施                          | 同上。Preview URL・SHA・確認日時は未取得          |

### E2Eスクリーンショット（証拠）

| ファイル                          | 内容                                                                                                                  |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `01-login.png`                    | ログイン画面（ブランド・デモ表示・フォーム）                                                                          |
| `02-dashboard.png`                | 初期ダッシュボード（要対策、CPI 0.91、SPI 0.80、EAC 11.05億、VAC −1.05億、TCPI 1.19、工種別、承認待ち2、紐づけ率90%） |
| `03-input-error.png`              | 部材未選択の入力エラー                                                                                                |
| `04-progress-form.png`            | 完了確定の入力と承認待ち                                                                                              |
| `05-approved.png`                 | 承認後のトーストと更新                                                                                                |
| `06-dashboard-after-approval.png` | 承認後のダッシュボード（EV 6.24億）                                                                                   |
| `07-rebaseline.png`               | 対策記録・再ベースラインv2の編集中                                                                                    |
| `08-dashboard-v2.png`             | v2有効化後のダッシュボード                                                                                            |
| `09-network-error.png`            | 通信エラーのバナーと再試行                                                                                            |
| `10-audit.png`                    | 監査ログ（承認・再ベースライン等）                                                                                    |
| `11-elements.png`                 | 部材・予算の紐づけ（22部材、紐づけ率90%）                                                                             |

## 4. カバレッジの境界

- 計算エンジンとAPI契約は自動テストで担保。
- 画面のNormal/Loading/Empty/入力エラー/通信エラー/成功はE2Eで確認。ただし **Loading/Emptyはスクリーンショット証拠が限定的**（スケルトンは一瞬、Emptyは「対策0件」で確認）。
- D1固有のバインドAPI（`prepare/bind/all`）はPreviewスモークで確認する予定。ローカルのSQLiteテストはSQL方言の一致を担保する。
- Workersランタイム固有の挙動（CookieのSecure、Assets配信、CSP）はPreviewで確認する予定。
- 負荷・性能・同時実行・長時間稼働・モバイル実機はMVPの対象外。

## 5. テストデータ

- すべて架空。`proj-demo-5d` のみ。
- 統合テストは専用DB `dtcp_test` を `DROP SCHEMA public CASCADE` して初期化する。DB名ガードあり。
- E2Eは `dtcp_mvp` を `--reset` してから実行する（デモ行のみ削除、`ALLOW_DEMO_RESET=1` 必須）。
- 本番・開発DBでは実行しない。

## 6. Drawing-to-5D（D25）第1段階の検証

2026-12-07 時点。対象は `src/d25/`（純粋ロジック）と `src/d25-ui/`（単一HTML UI）。仕様の正本は `docs/spec/`。

### 6.1 コマンド

```bash
pnpm typecheck && pnpm lint && pnpm format:check
pnpm test:unit            # d25-*.test.ts を含む
pnpm build:d25            # dist/d25/drawing-to-5d.html（単一HTML）
pnpm secret:scan
```

### 6.2 自動テスト（`tests/unit/d25-*.test.ts`）

| 領域                                                 | ファイル                                                                                        |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| コア（ID・JSON検証・監査ハッシュ連鎖・EVM・出来形）  | `d25-core`                                                                                      |
| 取り込み（DXF・工程表・予算CSV）・推定・標高         | `d25-ingest` `d25-estimate` `d25-elevation`                                                     |
| 3D幾何・数量・4D・指標・再ベースライン               | `d25-geometry` `d25-fourd` `d25-metrics` `d25-rebaseline`                                       |
| 工程対応の確信度（測点・工区・工種コード）           | `d25-linkest`                                                                                   |
| UI層の純粋関数（按分・レイヤ・平面図・3D・結合・4D） | `d25-ui-alloc` `d25-ui-layers` `d25-ui-plan2d` `d25-ui-scene3d` `d25-ui-schedule` `d25-ui-twin` |

UI層は DOM を作る部分と計算を分け、計算（視点操作・輪郭の割り当て・確認の差分・平面図のパス等）だけを単体テストしている。

### 6.3 ブラウザでの確認（localhost 配信・Chromium）

`pnpm build:d25` の成果物を `python3 -m http.server` で配り、手順は次のとおり。自動E2Eスクリプトとしてはコミットしていない（実行は手動）。

1. SCR-02: 3Dキャンバスに描画され、「動画で書き出す（WebM）」で `video/webm` がダウンロードされる
2. SCR-02: ドラッグで視点が変わり、回転・見下ろし角スライダーの値が連動する。凡例が4状態表示される
3. SCR-01: DXF（閉じた折れ線・工種名のレイヤ）を読み込むと、SCR-02 の3Dで区分が輪郭で押し出される
4. SCR-01: 工程表CSVを読むと、結合先に根拠・確信度・帯が出る。結べない行に警告が出る
5. SCR-01: レイヤが確信度の低い順に並び、選んだレイヤが平面図と3D下書きで強調される。確認を確定すると履歴に差分が出る

### 6.4 実行結果（PR #22 の head b653f32 で実行。旧スタック先端 cf6102f との差分は ci.yml のみ）

| 検査                                                 | 結果                         |
| ---------------------------------------------------- | ---------------------------- |
| `pnpm typecheck` / `pnpm lint` / `pnpm format:check` | ✅ 成功                      |
| `pnpm test:unit`                                     | ✅ 16ファイル・178件         |
| `pnpm test:integration`（`dtcp_test`）               | ✅ 36件                      |
| `pnpm build` / `pnpm build:d25`                      | ✅ 成功（単一HTML 約520KB）  |
| `pnpm secret:scan`                                   | ✅ 0 findings（135ファイル） |
| 6.3 のブラウザ確認 1〜5                              | ✅ 実施（各PRに結果を記載）  |

### 6.5 未検証・既知の限界

- ブラウザ確認は Chromium の1環境のみ。Safari・Firefox・タッチ操作は未確認。`MediaRecorder` 非対応の環境では動画を書き出せない旨を表示する。
- 動画に視点・輪郭が映っていることの目視確認は未実施（書き出しの成功と形式のみ確認）。
- 2回目以降の確認の差分表示、工程表の測点列つき結合の表示は単体テストのみ（実機未確認）。
- 工程対応の確信度の係数は仮の設定値で、WG の合意が必要。
- モデル版の繰り上げ（M1→M2）、横断面からの3D化（方式B）、図面注記からの数量推定、SCR-02 の3Dでの選択レイヤの強調は未実装。
- 性能（区分500×60か月で1秒以内）・長時間稼働・PDF取り込みは未検証。
