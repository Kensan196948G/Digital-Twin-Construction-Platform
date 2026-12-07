<p align="center">
  <img src="docs/assets/hero.svg" alt="5D EVM — 着地を、毎日読む。BIM部材・工程・実行予算をひとつに結び、CPI・SPI・EACを日次で確認する" width="100%">
</p>

<p align="center">
  <img src="https://img.shields.io/badge/status-MVP%20working-1a7f4b?style=flat-square" alt="status">
  <img src="https://img.shields.io/badge/tests-187%20passing-1a7f4b?style=flat-square" alt="tests">
  <img src="https://img.shields.io/badge/E2E-25%20steps-1a7f4b?style=flat-square" alt="e2e">
  <img src="https://img.shields.io/badge/runtime-Node%2022%20%2F%20Workers-1f6feb?style=flat-square" alt="runtime">
  <img src="https://img.shields.io/badge/db-PostgreSQL%20%2F%20D1-245b9a?style=flat-square" alt="db">
  <img src="https://img.shields.io/badge/design-OpenDesign-1a7f4b?style=flat-square" alt="design">
</p>

<p align="center">
  <b>🏗️ 建設工事の「出来高（EV）」と「原価（AC）」を部材単位でつなぎ、</b><br>
  <b>着地見込みと判定を、月次会議を待たずに毎日読むための個人向けMVP。</b>
</p>

<p align="center">
  <img src="docs/assets/status.svg" alt="検証状況: ローカル検証済み / CI・Preview配備はハーネスポリシーでブロック中" width="100%">
</p>

> [!IMPORTANT]
> **掲載している工事・金額・部材・原価はすべて架空のデモデータです。** 実在の取引・個人情報・会社の実データは含みません。
> このリポジトリは **個人利用のプロトタイプ** です。公開しているのは Drawing-to-5D 第1段階（単一HTML・架空データ・通信なし）のみで、旧MVP（Hono・DB・認証）は本番正式版ではありません。

---

## 🧭 これは何か

建設現場では、出来高も原価も「月末になってみないと分からない」状態になりがちです。BIM部材・工程・実行予算が別々に管理されていると、**どの部材が終わったから、いくら進んだのか**を自動で出せません。

このMVPは、その結節点を **部材** に置きます。

- 🧱 **部材 × 予算 × EVルール** をマスタで結ぶ
- ✅ **完了確定 → 承認** でEVを自動計上する
- 📊 **CPI / SPI / EAC 3シナリオ / VAC / TCPI** をその場で再計算する
- 🧭 **計画どおり / 要注意 / 要対策** を判定し、理由まで表示する
- 🛠️ **原因・対策・決定・期限** を記録し、必要なら **ベースライン v2** に引き直す

<p align="center">
  <img src="docs/assets/flow.svg" alt="主要フロー: 完了確定 → 承認 → EV再計算 → 判定・対策・再ベースライン" width="100%">
</p>

---

## 👥 4つの利用者像

このプロトタイプは、次の4つの立場で「明日から使えるか」を確かめられるように作っています。
各カードをクリックすると、最初に開く画面と操作が開きます。

<details open>
<summary><b>👷 現場技術者（工事係）— 完了を、その日のうちにEVへ</b></summary>

- **最初に開く画面**: 🧾 完了確定
- **できること**
  - 部材を選び、イベント（着手 / 完了 / 数量）・完了日・数量・証跡メモを入力して起票
  - 工種のEV計上ルール（0/100・50/50・数量比率）に合わせて、選択肢が自動で変わる
  - 承認待ち・自分の起票履歴・部材別の現在EVを確認
- **うれしいこと**
  - 既存の日報・写真・検査記録の延長で、二重入力せずにEVへつながる
  - 「この部材が終わったら、いくら進むか」が金額で見える
- **このMVPでの制約**: 入力者は `site-staff`、承認者は `owner` のラベルで二者確認を表現（実権限分離はBacklog）

</details>

<details>
<summary><b>🦺 現場管理者・監督者（所長）— 兆候を早く掴み、根拠で判断する</b></summary>

- **最初に開く画面**: 📊 現場ダッシュボード / ✅ 完了確定
- **できること**
  - 承認待ちの完了確定を **承認 / 却下**（承認すると即時再計算・スナップショット保存）
  - **CPI・SPI・標準EAC・VAC・TCPI** と、判定理由（閾値・継続日数）を確認
  - 工種別の予算・EV・AC・差異と、PV/EV/ACの推移を確認
  - 原価（実績 / コミット / 労務推定）を追加してACを補正
- **うれしいこと**
  - 「なぜ要対策なのか」が、指標・部材・原価内訳まで辿れる
  - 通信エラー・入力エラー・空状態でも、次の操作が分かる
- **このMVPでの制約**: 通知（Teams/メール）と夜間バッチは未実装（Backlog）

</details>

<details>
<summary><b>🏢 支店・本社の現場管理者 — 着地の幅と、判断の記録を残す</b></summary>

- **最初に開く画面**: 📊 現場ダッシュボード / 🛠️ 対策・再ベースライン
- **できること**
  - **EAC 3シナリオ（楽観 / 標準 / 悲観）** と VAC・TCPI を確認
  - 要対策の判定から、原因・対策・責任者・期限・決定を記録
  - 月別PVを編集して **再ベースライン v2** を作成・有効化（旧版は保持）
  - 監査ログで、誰が・いつ・何をしたかを確認
- **うれしいこと**
  - 着地見込みを1点の見立てではなく、**幅と根拠**で議論できる
  - 対策と計画の引き直しが、同じループで記録される
- **このMVPでの制約**: 複数現場の集約・支店/全社の3階層ダッシュボードは未実装（Backlog）

</details>

<details>
<summary><b>🛡️ 社内システム管理者 — 再現できて、戻せて、説明できる</b></summary>

- **最初に開く画面**: 🔗 部材・予算の紐づけ / 🛡️ 監査ログ / 📚 ドキュメント
- **できること**
  - 空の検証DBから **Migration → Seed → 起動 → Read/Write** を再現
  - PostgreSQL（ローカル）と D1（Preview）で **同一スキーマ・同一SQL** を検証
  - 認証（単一利用者パスワード + HMAC Cookie）と Secret の分離
  - 監査ログ、スナップショット、バックアップ/復旧手順の確認
- **うれしいこと**
  - 「ローカルでは動くがPreviewでは動かない」を減らすため、SQL方言を共通部分に限定
  - 失敗したときの復旧手順が README / `docs/deployment.md` にある
- **このMVPでの制約**: Entra ID SSO、WORM監査は未実装（Access 2名限定とadmin/userロールは実装済み、CI は #14 で設定済み）

</details>

---

## 🖥️ 画面

<table>
  <tr>
    <td width="62%" valign="top">
      <img src="docs/evidence/e2e/02-dashboard.png" alt="現場ダッシュボード: 要対策、CPI 0.91、SPI 0.80、EAC 3シナリオ、PV/EV/AC推移、工種別差異" width="100%">
      <br><sub><b>📊 現場ダッシュボード</b> — 判定理由、KPI、EAC 3シナリオ、AC内訳、推移、工種別差異、承認待ち、紐づけ率</sub>
    </td>
    <td width="38%" valign="top">
      <img src="docs/evidence/e2e/04-progress-form.png" alt="完了確定: 部材選択、イベント、完了日、数量、証跡、承認待ち一覧" width="100%">
      <br><sub><b>🧾 完了確定</b> — 起票、入力エラー、承認待ち、最近の起票</sub>
    </td>
  </tr>
  <tr>
    <td colspan="2" valign="top">
      <img src="docs/evidence/e2e/07-rebaseline.png" alt="対策・再ベースライン: 原因・対策・決定の記録、月別PVの変更、v2作成、原価追加" width="100%">
      <br><sub><b>🛠️ 対策・再ベースライン</b> — 原因・対策・決定、月別PVの引き直し、原価の追加入力、対策履歴</sub>
    </td>
  </tr>
</table>

---

## 🧱 Drawing-to-5D 第1段階（ブラウザのみ・単一HTML）

2026-12-07 の仕様変更（正本は [docs/spec/](docs/spec/README.md)）に基づく、通信なしで動く単一HTMLのPoCです。2D図面・工程表・実行予算から、4D（工程）と5D（出来高・原価）までを一続きで扱います。従来のサーバ構成（Hono・DB・Access）は第2段階の参考として残します（[docs/legacy-mvp/](docs/legacy-mvp/)）。

- 画面: SCR-01〜08（取り込み・推定確認、4D/簡易3D/WebM書き出し、ダッシュボード、進捗の起票・承認、対策・再ベースライン、按分・結合、監査検証、変遷）。実装状況と既知の限界は [docs/spec/README.md](docs/spec/README.md)。
- 計算・検証: `src/d25/`（監査のハッシュ連鎖、EVM、二者確認、再ベースライン、4D、押し出し）。読込時に改ざんを検査します。
- 生成: `pnpm build:d25` で `dist/d25/drawing-to-5d.html` を生成します（約510KB、外部通信なし）。保存はブラウザ内（IndexedDB）とJSONの書き出し・読込です。
- テスト: `pnpm test:unit`（D25の単体テスト含む）。
- 公開状況: 第1段階（単一HTML）は <https://evm.mirai-dx-platform.com> で公開中です（承認PR #21。配備した commit は `/version.json` で確認できます）。2026-12-07 から **Cloudflare Access で2名に限定**しています（承認PR #29。未認証は Access ログインへ転送、`workers.dev` 経路は閉鎖）。通信なし・架空データのみ。旧MVP（Hono・DB・認証）の本番化は対象外で、Previewのみです。配備手順は [docs/deployment-d25.md](docs/deployment-d25.md)。

## 🔐 認証とロール（2名限定）

- **Cloudflare Access**（Staging）で許可されたメールだけを通し、アプリ側の `app_users` で `admin` / `user` を判定します。
- 利用者（`USER_EMAIL`）: ダッシュボード閲覧、完了確定の起票。承認・原価・再ベースライン・監査は不可。
- 承認者・管理者（`ADMIN_EMAIL`）: 承認/却下、原価、対策、再ベースライン、監査、Seed。
- 実メールアドレスはリポジトリに保存せず、`ADMIN_EMAIL` / `USER_EMAIL` をSecretで設定します。
- ローカルは `AUTH_MODE=password` の単一パスワード（管理者として動作）。詳細は [ドメイン/Access設計](docs/cloudflare-domain-access.md)。

## 🖥️ UI（固定ビューポート）

- **左サイドバー固定**（ブランド / 現場 / ナビ / セッション / LIVE時計 / デモ注意）。
- **右詳細はタブ固定**。ダッシュボードは「サマリー / 原価・着地 / 出来高 / 承認」、進捗は「起票・承認待ち / 最近の起票」、対策は「対策・再ベースライン / 原価 / 履歴」。
- **ページスクロールなし**（`html/body` と `main` を `overflow:hidden`、コンテンツはビューポート内で切り替え）。部材・監査は8件ずつのページ送り。
- アイコンとモーション: タブのスライド/発光、KPIのカウントイン、チャートの線描画、判定ドットのパルス、LIVE時計、ブランドの浮遊、行のフェードイン、`prefers-reduced-motion` 対応。
- 証拠: [固定レイアウト検証](docs/evidence/ui-fixed/)（1440×900 / 1280×800、スクロール0・クリップなし）

## ✨ できること（実装済み）

|     | 機能                     | 内容                                                                                             |
| --- | ------------------------ | ------------------------------------------------------------------------------------------------ |
| 🧱  | **部材・予算の紐づけ**   | BIM部材（IFC GUID）と実行予算を按分率で結合。予算項目ごとの合計100%を検証し、紐づけ率をKPI化     |
| 🧮  | **EV計上エンジン**       | 0/100・50/50・数量比率・マイルストン。工種×有効日でルール版を選択                                |
| 🧾  | **完了確定フロー**       | 起票（pending）→ 承認 / 却下。承認時のみEVへ反映。二重処理は409                                  |
| 💰  | **AC補正**               | 実績原価 + 労務推定 + コミット原価の出来高相当分。推定比率を表示                                 |
| 📈  | **EVM指標**              | CV / SV / CPI / SPI / EAC 3シナリオ / VAC / TCPI を純粋関数で計算                                |
| 🧭  | **判定**                 | 閾値（0.90 / 0.95 / EAC 5%超）と**継続日数**で 計画どおり / 要注意 / 要対策                      |
| 🛠️  | **対策・再ベースライン** | 原因・対策・決定・期限の記録、月別PVの変更、v2の有効化、旧版保持                                 |
| 🗂️  | **監査ログ**             | 起票・承認・却下・原価・対策・再ベースラインを追記                                               |
| 🎨  | **状態設計**             | Loading / Empty / 入力エラー / 通信エラー / 成功。キーボード操作・ラベル・色だけに依存しない判定 |
| 🔐  | **Access認証・2ロール**  | Cloudflare Accessで2名のみ許可。`app_users` で admin/user を判定。ローカルはパスワード           |
| 🌐  | **2つの実行環境**        | ローカル = Node + PostgreSQL / Preview = Workers + D1。同一API・同一SQL                          |

---

## 🏗️ 構成

<p align="center">
  <img src="docs/assets/architecture.svg" alt="構成: Browser → Node+Hono+PostgreSQL（ローカル） / Workers+Hono+D1（Preview）。GitHubとOpenDesignが支える" width="100%">
</p>

| 層     | ローカル（検証）                           | Preview                                |
| ------ | ------------------------------------------ | -------------------------------------- |
| UI     | React 19 + Vite                            | 同じビルドを Workers Assets で配信     |
| API    | Hono + `@hono/node-server`                 | Hono on Cloudflare Workers             |
| DB     | PostgreSQL 16                              | Cloudflare D1（SQLite）                |
| 認証   | 単一利用者パスワード + HMAC Cookie         | Cloudflare Access + `app_users`（2名） |
| 設計   | OpenDesign `tech-utility` + anti-slop lint | —                                      |
| テスト | Vitest（Unit / Integration）               | Previewスモーク（配備後）              |

> **設計判断（ADR-0001）**: 構想書の技術選定は「叩き台」で、承認済み実装はありませんでした。MVPの最重要条件は「Cloudflare Previewで主要価値を操作できること」なので、APIをTypeScript（Hono）で実装し、ローカルはPostgreSQL、PreviewはD1としました。FastAPIはWorkersで動かず、ローカルPostgreSQLをインターネットへ公開する選択は避けています。詳細は [docs/architecture.md](docs/legacy-mvp/architecture.md)。

---

## 🚀 クイックスタート（ローカル / PostgreSQL）

**前提**: Node.js 22.12+ / pnpm 10+ / PostgreSQL 16+

```bash
# 0) 取得
git clone https://github.com/Kensan196948G/Digital-Twin-Construction-Platform.git
cd Digital-Twin-Construction-Platform
pnpm install

# 1) 空の検証DB
createdb dtcp_mvp

# 2) 環境変数（値はコミットしない）
export DATABASE_URL='postgresql:///dtcp_mvp?host=/var/run/postgresql'
export APP_PASSWORD_SHA256="$(printf '%s' 'your-password' | sha256sum | cut -d' ' -f1)"
export SESSION_SECRET='(32文字以上のランダム文字列)'
export APP_ENV=local
export DEMO_MODE=1
export AUTH_MODE=password
export ADMIN_EMAIL='admin@example.com'
export USER_EMAIL='user@example.com'

# 3) Migration → Seed（架空データ）
pnpm db:migrate
pnpm db:seed

# 4) API（別ターミナル）
pnpm dev

# 5) UI（別ターミナル）
pnpm dev:web
# → http://127.0.0.1:5173
```

- 🔐 ログインパスワードは `APP_PASSWORD_SHA256` の元になった文字列です。平文は保存しません。
- 🧪 テスト: `pnpm typecheck && pnpm lint && pnpm test:unit`
- 🗄️ 統合テスト: `createdb dtcp_test` → `TEST_DATABASE_URL='postgresql:///dtcp_test?host=/var/run/postgresql' pnpm test:integration`
- 🔁 Seedのリセット: `ALLOW_DEMO_RESET=1 pnpm db:seed -- --reset`（デモ行のみ削除）

---

## ✅ 検証状況（2026-12-06 時点）

| 検査                       |     結果      | 証拠                                                                                                                       |
| -------------------------- | :-----------: | -------------------------------------------------------------------------------------------------------------------------- |
| TypeScript 型検査          |      ✅       | `tsc --noEmit`                                                                                                             |
| ESLint                     |  ✅ 0 errors  | `eslint .`                                                                                                                 |
| Prettier                   |      ✅       | `prettier --check .`                                                                                                       |
| Unit テスト                |   ✅ 17/17    | `tests/unit/evm.test.ts`                                                                                                   |
| Integration テスト         |   ✅ 46/46    | API 36（PostgreSQL・SQLite・D1アダプタ各12）+ Access/JWT 10（`tests/integration/`）                                        |
| Production build           |      ✅       | Vite + esbuild（`dist/`）                                                                                                  |
| Secret scan                | ✅ 0 findings | `scripts/secret-scan.mjs`                                                                                                  |
| 実ブラウザ E2E             | ✅ 25ステップ | Chrome + Playwright、[スクリーンショット](docs/evidence/e2e/)                                                              |
| OpenDesign anti-slop lint  | ✅ 0 findings | `docs/design/ui-mockup.html`                                                                                               |
| Previewスモーク（dry-run） |   ✅ 12/12    | `scripts/preview-smoke.mjs`（Preview実行は未実施）                                                                         |
| Cloudflare Preview         |  ✅ 配備済み  | 旧MVPは `evm-stg` に Cloudflare Access 保護付きで配備（未認証は Access ログインへ 302）。実動作の再確認は未実施            |
| GitHub Actions CI          |  ✅ 設定済み  | `.github/workflows/ci.yml`（#14）。必須チェック `verify`（format・lint・型・unit・integration・build・secret scan・audit） |

**E2Eで実際に操作したこと**: ログイン → ダッシュボード → 入力エラー → 完了確定の起票 → 承認 → EV 5.99億→6.24億 → **再読込しても保持** → 対策記録 → 再ベースライン v2 → 通信エラーと再試行 → 監査ログ → 紐づけ率90%。

---

## 🚧 制限・ブロッカー（隠さない）

- ✅ **Cloudflare Preview配備**: 旧MVPは `evm-stg` に Cloudflare Access 保護付きで配備されています（未認証アクセスが Access ログインへ 302 になることを確認）。Preview上の主要業務フローの実動作確認は **未実施**です。
- ✅ **GitHub Actions CI**: `.github/workflows/ci.yml`（#14）で `verify` が動き、`main` の必須チェックになっています。`build:d25` は CI の検査に未追加です（`.github/workflows/**` は承認PRの対象）。
- 🎨 **OpenDesign**: デーモン（7456）が `ECONNREFUSED` のため、フルのartifact生成・登録は未実行です。design direction（`tech-utility`）と、導入済みパッケージの anti-slop linter を直接使って設計・検査しました。
- 🔐 **認証**: ローカルは単一利用者のパスワード。Staging は Cloudflare Access（JWT 検証）と admin/user ロール。Entra ID SSO・多要素認証は未実装。
- 🧱 **BIM連携**: IFC/CDEからの実取込は未実装。部材マスタはSeedの架空データ。
- 🔁 **外部連携**: 原価・購買・工程システムとのAPI/CSV連携、Teams/メール通知、夜間バッチは未実装。
- 🏢 **複数現場**: 現場1件のみ。支店・全社の3階層集約は未実装。
- 📉 **Earned Schedule / クリティカルパス**: 未実装。

---

## 🗺️ ロードマップ（優先順）

- 🥇 **P1**: Preview配備の許可 → D1 Migration/Seed → Preview E2E、CI復旧、Entra ID/ロール分離、IFC取込、原価・工程連携、通知、日次バッチ、監査のWORM化
- 🥈 **P2**: Earned Schedule、対策ライフサイクル、閾値マスタ、会計突合、労務負荷の併記
- 🥉 **P3**: 3階層ダッシュボード、4Dビューア、BIM未適用の簡易モード、予測高度化、本番基盤（Neon PostgreSQL + Hyperdrive）、E2E自動化

詳細: [docs/backlog.md](docs/backlog.md)

---

## 📚 ドキュメント

|     | ドキュメント                                            | 内容                                              |
| --- | ------------------------------------------------------- | ------------------------------------------------- |
| 🎯  | [要件・MVP範囲](docs/legacy-mvp/requirements.md)        | 目的、利用者、主要3フロー、対象外、受入条件       |
| 🏗️  | [アーキテクチャ](docs/legacy-mvp/architecture.md)       | 全体像、計算パイプライン、ADR、セキュリティ       |
| 🗄️  | [データベース](docs/database.md)                        | 15テーブル、Migration、Seed、バックアップ/復旧    |
| 🌐  | [API](docs/api.md)                                      | 認証、エラー形式、エンドポイント、計算式          |
| 🧪  | [テスト](docs/test.md)                                  | 実行コマンド、結果、カバレッジの境界              |
| 🚀  | [配備・運用](docs/deployment.md)                        | ローカル/Preview、Secrets、スモーク、ロールバック |
| 🌐  | [ドメイン/Access設計](docs/cloudflare-domain-access.md) | サブドメイン、Access 2名、ロール設計              |
| 🎨  | [UI設計（OpenDesign）](docs/design/README.md)           | 画面構成、デザイン判断、実装との対応              |
| 🗺️  | [Backlog](docs/backlog.md)                              | P1〜P3の改善項目                                  |

---

## 🙏 クレジット

- 原典: **5D EVM システム化構想書 v0.1**（`docs/source/5d-evm-system-plan.html`）
- 設計: **OpenDesign** `tech-utility` direction + anti-slop linter
- 実行基盤: **DeepSeek Harness** / Node.js / React / Hono / PostgreSQL / Cloudflare（Preview構成）
- デモデータ: すべて架空。実在の工事・取引・個人情報ではありません。

<p align="center"><sub>🏗️ 着地を、毎日読む。 — 5D EVM Personal MVP</sub></p>

<p align="center">
  <a href="https://github.com/deepseek-ai/deepseek-harness"><img src="https://img.shields.io/badge/powered_by-dsh-4D6BFE?style=flat-square&logo=deepseek&logoColor=white" alt="powered by dsh" width="121" height="20"></a>
</p>
