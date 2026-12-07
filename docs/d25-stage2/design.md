# Drawing-to-5D 第2段階（社内サーバ版）設計 v0.1

作成: 2026-12-08 / 状態: **設計・実装中（ステージング未配備）**
対象: `evm.mirai-dx-platform.com` の D25 第1段階（単一HTML）を、複数現場・複数利用者で運用するためのサーバ版。

> 金額・人員・SLO などの数値は、明記がない限り**設計上の例**であり、実データではない。

---

## 1. 背景と目的

第1段階の D25 は「ブラウザだけ・通信なし・単一HTML」で、データは端末の IndexedDB に保存する。この形は導入が速い一方、次の制約がある。

| 制約                               | 第2段階で解くこと                                                    |
| ---------------------------------- | -------------------------------------------------------------------- |
| データが端末に閉じる               | 現場ごとにサーバ保存し、版つきで共有する                             |
| 役割は画面で選ぶだけ（強制力なし） | サーバ側でメンバーシップと役割を強制する                             |
| 原価の金額を閲覧者も見られる       | 役割に応じて原価明細を返さない（閲覧者は月別合計のみ）               |
| 監査ログは端末内                   | サーバ保存時にハッシュ連鎖を検証し、版の checksum を固定する         |
| 同時編集で上書きが起きる           | 楽観ロック（baseVersion + checksum）で競合を検出し、自動マージしない |

第2段階 v0.1 のゴールは、**「現場JSON（`d25/1.0`）をサーバに保存し、権限どおりに見せ、版の競合と改ざんを検出できる」**こととする。

---

## 2. スコープ

### 2.1 対象（v0.1）

- 現場の作成・一覧・取得（版指定）
- 現場JSONの版保存（検証・checksum・監査連鎖の検証、楽観ロック）
- メンバーと役割（`site-staff` / `owner` / `cost` / `dx` / `viewer`）の管理
- 原価明細の閲覧制限（`owner` / `cost` / `dx` のみ。他は月別合計）
- 版の監査検証 API（checksum と監査連鎖）
- クライアント同期（保存・読込・競合検出・オフラインキュー）
- 既存の認証（Cloudflare Access JWT + `app_users`）の再利用

### 2.2 対象外（後続）

- Entra ID（OIDC）本接続。v0.1 は Access。claims → 役割の対応は Adapter で差し替え可能にする
- AI推定（区分Dの承認済み環境）、SXF・PDF・Excel・点群の取込、原価システム連携
- Blender 高画質動画、CDE 4状態の版管理
- 完了確定のサーバ側ワークフロー（v0.1 は現場JSONの版として保存。API での起票・承認は後続）
- 本番配備（安全ゲートの承認後に別途）

---

## 3. 決定事項（ADR）

### ADR-D25S2-001: 既存 Worker（Hono + D1）に `/api/v2` を追加する

- **理由**: 認証（Access JWT 検証・`app_users`・サービストークン）、D1 アダプタ、CI、ステージングが既に動いている。新規 Worker を作ると認証・配備・監視が二重化する。
- **影響**: 既存 `/api/*`（旧MVP）と同居する。D25 の現場JSONは大きいため、`/api/v2` だけボディ上限を 10MB に広げる（旧APIは 100KB のまま）。ただし D1 の行サイズ上限 2MB に合わせ、payload は UTF-8 で 1.8MB を超えたら 422 `payload_too_large` で拒否する。
- **代替**: 別 Worker（分離はできるが運用二重化）、Pages Functions（D1バインディングとテスト資産を再利用しにくい）は却下。

### ADR-D25S2-002: 現場JSONは「版」として不変保存する

- **理由**: 監査・再現・ロールバックの単位を版にする。`d25_site_versions` は追記のみで、更新しない。
- **影響**: 版番号は現場ごとの連番。`checksum = SHA-256(canon(site))` を保存し、読み出し時に再計算して照合できる。保存容量は増える（D1 Free の 5GB の範囲で運用し、必要ならアーカイブ）。
- **代替**: 差分保存（複雑・復元手順が増える）、上書き保存（監査不能）は却下。

### ADR-D25S2-003: 認証は Access、認可は現場メンバーシップで行う

- **理由**: 既存の Access グループ（2名）と JWT 検証をそのまま使える。Entra ID は第2段階の本要件だが、テナント設定なしに実装・検証できない。
- **決定**: `app_users.role = admin` は全現場の `dx` として扱う。それ以外は `d25_site_members` の役割。メンバーでない利用者には **404**（現場の存在を漏らさない）。
- **移行**: OIDC の claims（`oid`/`email`/`groups`）→ `app_users` / `d25_site_members` の対応を `AuthAdapter` として分離し、Entra ID 接続時に差し替える。

### ADR-D25S2-004: 原価は「明細」と「集計」を分ける

- **理由**: 要件（第2段階）で「原価の金額は承認者・工務原価・DX推進に限定（閲覧者は集計値）」とされている。
- **決定**: `owner` / `cost` / `dx` は `site.costs` をそのまま返す。`site-staff` / `viewer` には `costs: []` とし、`costSummary`（月別の actual/commit/labor/合計）を返す。予算（PV・BAC）は計画値のため閲覧可能とする。
- **限界**: 画面側で原価を再構成できないよう、API が明細を返さないことを保証する。エクスポート機能を追加する場合は同じ制限を適用する。

### ADR-D25S2-005: 競合は自動マージしない

- **理由**: 現場JSONは相互参照が多く、機械的なマージは不整合（按分合計・EV率・監査連鎖）を生む。
- **決定**: 保存時に `baseVersion` を必須とする（未指定は 400 `base_version_required`）。現在版と照合し、不一致は 409 `version_conflict`（現在版番号を返す）。同一 checksum は 409 `no_change`。クライアントは競合時に自動上書きせず、利用者に「読み込んでから保存」を促す。

### ADR-D25S2-006: 監査は「クライアントの連鎖」+「サーバの版固定」の二段

- **理由**: D25 の監査ログはクライアントでハッシュ連鎖を作る。サーバは保存時に `loadProject` で連鎖を検証し、版の checksum と監査 head を固定する。
- **影響**: 末尾レコードの削除や全体再計算の改ざんは、クライアント連鎖だけでは検知できない（仕様の既知の限界）。サーバ側の版履歴（checksum・作成者・時刻）と `audit_log` により、版のすり替えは検出できる。WORM は後続。
- **決定**: 保存時に `E-AUD-001` なら 422 `audit_broken` で拒否する。

---

## 4. アーキテクチャ

```text
ブラウザ（D25 UI / 単一HTML or サーバ配信）
  ├─ 既存: IndexedDB（端末保存・オフライン）
  └─ 追加: sync.ts ── fetch /api/v2/* ──┐
                                        ▼
Cloudflare Access（2名 + サービストークン）
                                        ▼
Worker（Hono）
  ├─ /api/*   旧MVP（既存）
  └─ /api/v2/* D25サーバ版（今回）
        ├─ requireAuth（JWT検証・app_users）
        ├─ d25/routes.ts（現場・版・メンバー・検証）
        ├─ d25/domain.ts（役割・原価の可視性・checksum）
        └─ d25/repo.ts（D1 / PostgreSQL 共通SQL）
                                        ▼
D1（staging: dtcp-5d-evm-preview / 本番: 別DBを想定）
  d25_sites / d25_site_versions / d25_site_members
```

---

## 5. データモデル

### 5.1 `d25_sites`

| 列                          | 型   | 説明                                       |
| --------------------------- | ---- | ------------------------------------------ |
| `id`                        | TEXT | `site_<uuid>`                              |
| `code`                      | TEXT | 現場コード（`site.site.code`、一意）       |
| `name`                      | TEXT | 現場名                                     |
| `site_type`                 | TEXT | `river` / `development` / `road` / `coast` |
| `created_by` / `created_at` | TEXT | 作成者・作成日時                           |
| `updated_at`                | TEXT | 最終更新                                   |
| `current_version_id`        | TEXT | 現在版（`d25_site_versions.id`）           |
| `status`                    | TEXT | `active` / `archived`                      |

### 5.2 `d25_site_versions`（追記のみ）

`id` / `site_id` / `version_no`（現場内の連番） / `payload`（`d25/1.0` JSON 文字列） / `checksum` / `schema_version` / `audit_head` / `audit_count` / `created_by` / `created_at` / `note`。
`UNIQUE(site_id, version_no)`。

### 5.3 `d25_site_members`

`site_id` / `email` / `role`（`site-staff` / `owner` / `cost` / `dx` / `viewer`） / `created_at`。
`PRIMARY KEY(site_id, email)`。

### 5.4 既存 `audit_log` の再利用

現場作成・版保存・メンバー変更を `entity = d25_site / d25_site_member` として記録する（既存テーブル）。

---

## 6. API（`/api/v2`）

| メソッド | パス                        | 権限       | 内容                                     |
| -------- | --------------------------- | ---------- | ---------------------------------------- |
| GET      | `/sites`                    | 認証済み   | 自分がメンバーの現場一覧（admin は全件） |
| POST     | `/sites`                    | 認証済み   | 現場作成（作成者は owner、version 1）    |
| GET      | `/sites/:id?version=N`      | メンバー   | 現場JSON（役割に応じて原価を制限）       |
| GET      | `/sites/:id/versions`       | メンバー   | 版一覧（メタ情報のみ）                   |
| POST     | `/sites/:id/versions`       | owner / dx | 版保存（検証・checksum・競合検出）       |
| GET      | `/sites/:id/audit`          | メンバー   | 現在版の監査ログ                         |
| POST     | `/sites/:id/verify`         | メンバー   | checksum と監査連鎖の照合                |
| GET      | `/sites/:id/members`        | owner / dx | メンバー一覧                             |
| PUT      | `/sites/:id/members/:email` | owner / dx | 役割の追加・変更（最後の owner は不可）  |
| DELETE   | `/sites/:id/members/:email` | owner / dx | メンバー削除（最後の owner は不可）      |

エラーは `{ error: { code, message, details? } }`。主なコード: `invalid_site` / `audit_broken` / `version_conflict` / `no_change` / `code_conflict` / `forbidden` / `last_owner` / `not_found`。

---

## 7. 役割マトリクス

| 操作                  | site-staff    | owner | cost | dx  | viewer        |
| --------------------- | ------------- | ----- | ---- | --- | ------------- |
| 現場閲覧              | ○             | ○     | ○    | ○   | ○             |
| 原価明細の閲覧        | ×（集計のみ） | ○     | ○    | ○   | ×（集計のみ） |
| 版の保存              | ×             | ○     | ×    | ○   | ×             |
| 承認・却下（後続API） | ×             | ○     | ×    | ○   | ×             |
| メンバー管理          | ×             | ○     | ×    | ○   | ×             |
| 監査の閲覧・検証      | ○             | ○     | ○    | ○   | ○             |

アプリ管理者（`app_users.role = admin`）は全現場で `dx` として扱う。

---

## 8. セキュリティ

- **認証**: 既存の Access JWT 検証（RS256・iss・aud・exp・nbf）と `app_users.is_active`。サービストークンは allowlist のみ。`/api/v2` ではサービストークンを **viewer（読み取り専用・原価は集計）** として扱い、作成・版保存・メンバー管理を拒否する。
- **IDOR**: 現場IDを知っていても、メンバーでなければ 404。メンバーで権限不足なら 403。
- **原価の漏えい**: 役割に応じて API が明細を返さない。`costSummary` は月別合計のみ。
- **CSRF**: 既存の Origin 検査（同一オリジン以外の書き込みを拒否）を継承。
- **入力**: `loadProject`（zod + 参照整合 + 二者確認 + 監査連鎖）を通った JSON だけを保存。ボディ上限 10MB、payload は 1.8MB 上限（D1 の 2MB 行制限）。
- **読み出し時の整合性**: `GET /sites/:id` は checksum・監査 head・監査件数を再計算し、`integrity` を返す。クライアントは不一致時に読み込みを中止する。`verify` は `metadataOk` も返す。
- **最後の owner**: 降格・削除を 409 で拒否し、現場が管理不能になるのを防ぐ。
- **既知の限界**: 監査ログの末尾削除・全体再計算はクライアント連鎖では検知できない。版 checksum とサーバ監査で検出する範圍を明記する。WORM・DB権限分離は後続。
- **既知の限界（競合）**: 最後の owner 保護は、更新後の再確認と補償（0人なら owner に戻す）で「owner 0人」を防ぐが、DB 制約による原子的な保証ではない。版保存・現場作成の同時実行は UNIQUE 制約違反を 409 に変換する。所有者変更の厳密な直列化は DB 制約・トランザクション分離で強化する（後続）。
- **既知の限界（配信）**: クライアント同期は `<meta name="d25-api-base">` がある画面（サーバ配信モード）でのみ有効。単一HTML（既定ビルド）は従来どおり通信しない（CSP `connect-src 'none'`）。

---

## 9. 同期と競合

1. クライアントは同期状態（`siteId` / `siteCode` / `versionNo`）を IndexedDB に保持する。
2. 「サーバに保存」は現在の現場JSONを `POST /sites/:id/versions` へ送る（`baseVersion` = 同期済み版番号）。
3. 201: 版番号を更新。409 `version_conflict`: 自動上書きせず、サーバ読込を促す。409 `no_change`: 変更なし。ネットワーク失敗: オフラインキューに残し、次回送信。
4. 「サーバから読み込む」は `GET /sites/:id`。役割が集計のみの場合は `costSummary` を使う。

---

## 10. 受入基準（v0.1）

- [ ] 現場作成 → 一覧 → 取得ができ、作成者が owner になる
- [ ] 非メンバーは一覧に出ず、ID 直接指定でも 404
- [ ] owner が版を保存でき、古い baseVersion は 409、同一内容は 409 no_change
- [ ] `viewer` / `site-staff` には原価明細が返らず、月別合計だけが返る
- [ ] 監査連鎖が切れた JSON は 422 で保存できない
- [ ] verify が checksum・監査の一致を返す
- [ ] 最後の owner は降格・削除できない
- [ ] 既存の旧MVP API・UI・D25 第1段階のビルドが壊れない（CI `verify` 成功）
- [ ] 統合テスト（PostgreSQL / SQLite / D1アダプタの既存スイート）と新規テストが通る

---

## 11. 残課題

- Entra ID（OIDC）接続と claims → 役割のマッピング
- 完了確定のサーバ側ワークフロー（起票・承認・取消の API 化、二者確認の実装）
- 原価システム・工程表の取込、AI推定（承認済み環境）
- CDE 4状態の版管理、WORM 監査、D1 のバックアップ自動化
- 本番配備（D1/Worker/Access）と受入。ステージング配備は既存の `evm-stg` を使用
- 同期 UI のオフライン競合の詳細（複数端末での同時編集シナリオ）

---

## 12. 独立レビュー反映（2026-12-08）

PR #33 の独立レビュー（High 5 / Medium 8 / Low 7）を受け、次を反映した。

| 指摘                             | 対応                                                                                                                  |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| H-1 版保存の同時実行が 500       | UNIQUE 違反を捕捉し、版が進んでいれば 409 `version_conflict`。回帰テスト追加                                          |
| H-2 現場作成の同時実行が 500     | 制約違反を 409 `code_conflict` に変換。回帰テスト追加                                                                 |
| H-3 最後の owner の TOCTOU       | 更新・削除後の再確認と補償で owner 0人を防止。並行降格テスト追加                                                      |
| H-4 オフラインキューの恒久停止   | 非ネットワーク 4xx は `sync-failed` へ退避し、後続と現在現場の保存を継続                                              |
| H-5 現行配備で同期が動かない     | `<meta name="d25-api-base">` がある場合のみ有効。`D25_SERVER_MODE=1` のビルドだけ meta と `connect-src 'self'` を付与 |
| M-1 識別情報のドリフト           | 版保存時に code 変更を 422 `code_mismatch`。name/type は同時更新                                                      |
| M-2 読み出し時の未検証           | `integrity`（checksum / auditHead / auditCount）を返し、クライアントは不一致時に中止。`verify` に `metadataOk`        |
| M-3 baseVersion 任意             | 必須化（未指定 400）                                                                                                  |
| M-4 別現場の競合を破棄           | `sync-conflicts` に保持し、UI に他現場の競合件数を表示                                                                |
| M-5 集計ロールの AC=0 と原価消失 | `costSummary` から costs を合成して KPI を計算。集計データは保存不可・端末保存しない                                  |
| M-6 D1 2MB 行上限                | payload 1.8MB 上限（422 `payload_too_large`）                                                                         |
| M-7 N+1                          | 一覧を LEFT JOIN で1クエリ化。versions は 50 件上限を明記                                                             |
| M-8 サービストークンの過大権限   | `/api/v2` は viewer（読み取り・集計）に限定                                                                           |
| L-2 メールの二重 decode          | Hono のデコード結果をそのまま使用。malformed は 400                                                                   |
| L-4 ゴースト owner               | `app_users` に存在する有効ユーザーのみメンバー追加可                                                                  |
| L-5 outbox の不正要素            | `sync-failed` へ退避し、黙って捨てない                                                                                |

残る既知の限界: 監査ログの末尾削除・全体再計算（クライアント連鎖の限界）、レート制限・クォータ、DB 行ロックによる厳密な直列化、WORM、端末内の平文保存。いずれも後続で扱う。
