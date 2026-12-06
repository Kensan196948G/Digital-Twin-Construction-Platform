-- 5D EVM プロトタイプ 初期スキーマ
-- PostgreSQL / SQLite(D1) 共通。型は TEXT / INTEGER のみを使い、日付は ISO-8601 文字列、
-- 金額は円の整数、比率は x1000 の整数で保持する。アプリ側で計算する。
-- 再実行可能（CREATE ... IF NOT EXISTS）。

CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  bac INTEGER NOT NULL CHECK (bac > 0),
  planned_months INTEGER NOT NULL CHECK (planned_months > 0),
  start_date TEXT NOT NULL,
  as_of_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS baseline_versions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  version_no INTEGER NOT NULL,
  label TEXT NOT NULL,
  is_active INTEGER NOT NULL CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL,
  approved_by TEXT NOT NULL,
  UNIQUE (project_id, version_no)
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_baseline_active
  ON baseline_versions (project_id) WHERE is_active = 1;

CREATE TABLE IF NOT EXISTS baseline_months (
  id TEXT PRIMARY KEY,
  baseline_id TEXT NOT NULL REFERENCES baseline_versions(id) ON DELETE CASCADE,
  month_index INTEGER NOT NULL CHECK (month_index > 0),
  pv_amount INTEGER NOT NULL CHECK (pv_amount >= 0),
  UNIQUE (baseline_id, month_index)
);

CREATE TABLE IF NOT EXISTS budget_items (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  work_type TEXT NOT NULL,
  account TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount >= 0),
  is_non_element INTEGER NOT NULL DEFAULT 0 CHECK (is_non_element IN (0, 1)),
  UNIQUE (project_id, code)
);

CREATE TABLE IF NOT EXISTS bim_elements (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  ifc_guid TEXT NOT NULL,
  name TEXT NOT NULL,
  floor TEXT NOT NULL,
  work_type TEXT NOT NULL,
  quantity INTEGER NOT NULL DEFAULT 0,
  unit TEXT NOT NULL DEFAULT '',
  planned_month INTEGER NOT NULL DEFAULT 1,
  UNIQUE (project_id, ifc_guid)
);

CREATE TABLE IF NOT EXISTS element_budget_links (
  id TEXT PRIMARY KEY,
  element_id TEXT NOT NULL REFERENCES bim_elements(id) ON DELETE CASCADE,
  budget_item_id TEXT NOT NULL REFERENCES budget_items(id) ON DELETE CASCADE,
  allocation_pct INTEGER NOT NULL CHECK (allocation_pct > 0 AND allocation_pct <= 100),
  UNIQUE (element_id, budget_item_id)
);

CREATE TABLE IF NOT EXISTS ev_rules (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  work_type TEXT NOT NULL,
  rule_type TEXT NOT NULL CHECK (rule_type IN ('0_100', '50_50', 'quantity', 'milestone')),
  rule_version INTEGER NOT NULL,
  effective_from TEXT NOT NULL,
  UNIQUE (project_id, work_type, rule_version)
);

CREATE TABLE IF NOT EXISTS progress_events (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  element_id TEXT NOT NULL REFERENCES bim_elements(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL CHECK (event_type IN ('start', 'complete', 'quantity')),
  quantity INTEGER,
  occurred_on TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')),
  note TEXT NOT NULL DEFAULT '',
  evidence_ref TEXT NOT NULL DEFAULT '',
  submitted_by TEXT NOT NULL,
  approved_by TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_progress_events_project_date
  ON progress_events (project_id, occurred_on);
CREATE INDEX IF NOT EXISTS ix_progress_events_status
  ON progress_events (project_id, status);

CREATE TABLE IF NOT EXISTS cost_records (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('actual', 'commit', 'labor')),
  work_type TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount >= 0),
  period TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_cost_records_project_period
  ON cost_records (project_id, period, kind);

CREATE TABLE IF NOT EXISTS metric_snapshots (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  snapshot_date TEXT NOT NULL,
  baseline_version_id TEXT NOT NULL REFERENCES baseline_versions(id) ON DELETE RESTRICT,
  pv INTEGER NOT NULL,
  ev INTEGER NOT NULL,
  ac INTEGER NOT NULL,
  cpi_x1000 INTEGER NOT NULL,
  spi_x1000 INTEGER NOT NULL,
  eac_opt INTEGER NOT NULL,
  eac_exp INTEGER NOT NULL,
  eac_pess INTEGER NOT NULL,
  vac_exp INTEGER NOT NULL,
  tcpi_x1000 INTEGER NOT NULL,
  judgment TEXT NOT NULL CHECK (judgment IN ('normal', 'watch', 'action')),
  below_warn_days INTEGER NOT NULL DEFAULT 0,
  data_quality INTEGER NOT NULL DEFAULT 0 CHECK (data_quality IN (0, 1)),
  created_at TEXT NOT NULL,
  UNIQUE (project_id, snapshot_date)
);
CREATE INDEX IF NOT EXISTS ix_metric_snapshots_project_date
  ON metric_snapshots (project_id, snapshot_date);

CREATE TABLE IF NOT EXISTS corrective_actions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  snapshot_id TEXT REFERENCES metric_snapshots(id) ON DELETE SET NULL,
  judgment TEXT NOT NULL,
  cause TEXT NOT NULL,
  action TEXT NOT NULL,
  owner TEXT NOT NULL,
  due_date TEXT NOT NULL DEFAULT '',
  decision TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('open', 'closed')),
  new_baseline_version_id TEXT REFERENCES baseline_versions(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_corrective_actions_project
  ON corrective_actions (project_id, created_at);

CREATE TABLE IF NOT EXISTS project_thresholds (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  warn_x1000 INTEGER NOT NULL DEFAULT 950,
  action_x1000 INTEGER NOT NULL DEFAULT 900,
  eac_overrun_x1000 INTEGER NOT NULL DEFAULT 50,
  warn_days INTEGER NOT NULL DEFAULT 14
);

CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  entity TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  action TEXT NOT NULL,
  actor TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_audit_log_project_created
  ON audit_log (project_id, created_at);

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT ''
);
