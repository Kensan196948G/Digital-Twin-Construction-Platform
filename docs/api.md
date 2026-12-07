# API

ベースURL: ローカル `http://127.0.0.1:8787` / Preview `https://<worker>.<account>.workers.dev`

## 1. 認証

- `POST /api/auth/login` に `{ "password": "..." }` を送ると、HttpOnly Cookie `dtcp_session` を返す。
- 以降の `/api/*` は Cookie 必須。未認証は `401`。
- `POST /api/auth/logout` で Cookie を削除。
- `GET /api/me` で利用者・環境・デモモードを確認。
- 書き込み系で `Origin` が同一でない場合は `403 forbidden_origin`。
- ログイン失敗が5回/5分を超えると `429 too_many_attempts`。

## 2. 共通エラー形式

```json
{ "error": { "code": "validation_error", "message": "入力内容を確認してください" } }
```

| code                             | 意味                                     |
| -------------------------------- | ---------------------------------------- |
| `unauthorized`                   | 未ログイン・セッション期限切れ           |
| `invalid_credentials`            | パスワード不一致                         |
| `validation_error`               | 入力不正（日付・数量・必須）             |
| `rule_mismatch`                  | 工種のEV計上ルールとイベント種別が不整合 |
| `not_found`                      | 現場・部材・イベントが存在しない         |
| `conflict`                       | 既に承認/却下済み                        |
| `forbidden` / `forbidden_origin` | 権限・オリジン不一致                     |
| `config_error`                   | 認証設定が未完了（fail closed）          |
| `internal_error`                 | 想定外。詳細はログのみ（秘密は返さない） |

## 3. エンドポイント

### `GET /api/health`

認証不要。DBへ `SELECT 1` を実行。

```json
{ "ok": true, "appEnv": "local", "configReady": true, "time": "2026-12-06T04:51:30.416Z" }
```

### `GET /api/projects`

現場一覧。

```json
{
  "projects": [
    {
      "id": "proj-demo-5d",
      "code": "DEMO-5D-001",
      "name": "...",
      "bac": 1000000000,
      "asOfDate": "2026-09-30"
    }
  ]
}
```

### `GET /api/projects/:id/dashboard?asOf=YYYY-MM-DD`

`asOf` 省略時は現場の基準日。計算結果と履歴・承認待ち・対策を返す。

主要フィールド:

```json
{
  "project": { "...": "" },
  "asOf": "2026-09-30",
  "baseline": { "versionNo": 1, "label": "初期ベースライン v1", "isActive": true },
  "metrics": {
    "bac": 1000000000,
    "pv": 750000000,
    "ev": 599000000,
    "ac": 662000000,
    "cv": -63000000,
    "sv": -151000000,
    "cpi": 0.906,
    "spi": 0.799,
    "eacOpt": 1062000000,
    "eacExp": 1104000000,
    "eacPess": 1216000000,
    "vacExp": -104000000,
    "tcpi": 1.185
  },
  "judgment": {
    "level": "action",
    "label": "要対策",
    "reasons": ["SPI 0.80 が要対策閾値 0.90 未満", "..."],
    "belowWarnDays": 56,
    "warnDaysRequired": 14,
    "dataQuality": { "flagged": false, "reasons": [] }
  },
  "trend": [
    {
      "date": "2026-07-31",
      "pv": 410000000,
      "ev": 390000000,
      "ac": 376000000,
      "cpi": 1.038,
      "spi": 0.952,
      "judgment": "normal"
    }
  ],
  "workTypes": [
    {
      "workType": "コンクリート",
      "budget": 250000000,
      "ev": 150000000,
      "ac": 163000000,
      "variance": -13000000,
      "progressPct": 60,
      "rule": "0_100"
    }
  ],
  "costBreakdown": {
    "actual": 540000000,
    "commitAdjusted": 62000000,
    "labor": 60000000,
    "estimatedRatio": 0.184
  },
  "pending": { "count": 2, "items": [] },
  "actions": [],
  "counts": { "elements": 22, "approvedEvents": 18, "pendingEvents": 2, "snapshots": 9 },
  "linkIntegrity": { "linkedBudgetAmount": 900000000, "linkRatePct": 90, "brokenLinks": [] }
}
```

### `GET /api/projects/:id/elements`

部材ごとのEV・進捗・適用ルール。

### `GET /api/projects/:id/events`

直近100件の完了確定（ステータス問わず）。

### `POST /api/projects/:id/progress-events`

```json
{
  "elementId": "el-demo-設備-04",
  "eventType": "complete",
  "quantity": null,
  "occurredOn": "2026-09-29",
  "note": "2F電気配線 完了",
  "evidenceRef": "demo://evidence/001"
}
```

- `eventType`: `start` / `complete` / `quantity`
- `0_100` 工種の `start` は `400 rule_mismatch`。
- `quantity` 工種の `quantity` イベントは数量必須。
- 起票時は `pending`。EVには含まれない。`201 { "event": { "id": "evt_...", "status": "pending" } }`

### `POST /api/progress-events/:eventId/approve` / `reject`

- 承認でEVを再計算し、当日スナップショットをupsert。ダッシュボード全体を返す。
- 却下はEVを変えず、承認待ちから除く。
- 既処理は `409 conflict`。

### `POST /api/projects/:id/costs`

```json
{ "kind": "actual", "workType": "鉄筋", "amount": 5000000, "period": "2026-09", "note": "追加入力" }
```

`kind`: `actual` / `commit` / `labor`。`period` は `YYYY-MM`。追加後に再計算し、ダッシュボードを返す。

### `POST /api/projects/:id/actions`

```json
{
  "cause": "鉄骨建方の遅れ",
  "action": "人員を2名追加",
  "owner": "現場所長",
  "dueDate": "2026-10-31",
  "decision": "経営会議で承認"
}
```

`201 { "action": {...}, "dashboard": {...} }`。監査ログに記録。

### `POST /api/projects/:id/baselines`

```json
{
  "label": "対策後の再ベースライン v2",
  "adjustments": [{ "monthIndex": 7, "pvAmount": 100000000 }]
}
```

- 現行版をコピーし、指定月のPVを差し替えた新版を作成。旧版は `is_active=0` で保持。
- 月の重複・計画月数外は400。作成後に再計算し、`201 { "baseline": {...}, "dashboard": {...} }`。

### `POST /api/projects/:id/recalculate`

現在の基準日で再計算し、スナップショットをupsert。ダッシュボードを返す。

### `GET /api/projects/:id/snapshots`

日次スナップショット一覧（CPI/SPIはx1000から復元）。

### `GET /api/projects/:id/baseline-months`

現行ベースラインの月別PV。再ベースライン画面の初期値に使う。

### `GET /api/projects/:id/audit`

直近50件の監査ログ。

### `POST /api/admin/seed`

`DEMO_MODE=1` のときだけ。`{ "reset": true, "confirm": "RESET_DEMO" }` でデモ行のみ再投入。通常は `{}`。

## 4. 計算式（レスポンスの意味）

| 指標     | 式                            |
| -------- | ----------------------------- |
| CV       | EV − AC                       |
| SV       | EV − PV                       |
| CPI      | EV ÷ AC                       |
| SPI      | EV ÷ PV                       |
| EAC 楽観 | AC + (BAC − EV)               |
| EAC 標準 | BAC ÷ CPI                     |
| EAC 悲観 | AC + (BAC − EV) ÷ (CPI × SPI) |
| VAC      | BAC − EAC標準                 |
| TCPI     | (BAC − EV) ÷ (BAC − AC)       |

詳細と判定ルールは [architecture.md](legacy-mvp/architecture.md)。
