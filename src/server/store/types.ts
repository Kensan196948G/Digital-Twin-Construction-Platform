// データベース行の型と、PostgreSQL / D1(SQLite) 共通の最小インターフェース。
// SQL は `?` プレースホルダで書き、各アダプタが方言へ変換する。

export type Param = string | number | null;

export interface DbStatement {
  sql: string;
  params?: Param[];
}

export interface Db {
  all<T>(sql: string, params?: Param[]): Promise<T[]>;
  run(sql: string, params?: Param[]): Promise<void>;
  batch(statements: DbStatement[]): Promise<void>;
}

export interface DbHandle {
  db: Db;
  close(): Promise<void>;
}

export interface ProjectRow {
  id: string;
  code: string;
  name: string;
  bac: number;
  planned_months: number;
  start_date: string;
  as_of_date: string;
  status: string;
  created_at: string;
}

export interface BaselineVersionRow {
  id: string;
  project_id: string;
  version_no: number;
  label: string;
  is_active: number;
  created_at: string;
  approved_by: string;
}

export interface BaselineMonthRow {
  id: string;
  baseline_id: string;
  month_index: number;
  pv_amount: number;
}

export interface BudgetItemRow {
  id: string;
  project_id: string;
  code: string;
  name: string;
  work_type: string;
  account: string;
  amount: number;
  is_non_element: number;
}

export interface BimElementRow {
  id: string;
  project_id: string;
  ifc_guid: string;
  name: string;
  floor: string;
  work_type: string;
  quantity: number;
  unit: string;
  planned_month: number;
}

export interface ElementBudgetLinkRow {
  id: string;
  element_id: string;
  budget_item_id: string;
  allocation_pct: number;
}

export interface EvRuleRow {
  id: string;
  project_id: string;
  work_type: string;
  rule_type: '0_100' | '50_50' | 'quantity' | 'milestone';
  rule_version: number;
  effective_from: string;
}

export interface ProgressEventRow {
  id: string;
  project_id: string;
  element_id: string;
  event_type: 'start' | 'complete' | 'quantity';
  quantity: number | null;
  occurred_on: string;
  status: 'pending' | 'approved' | 'rejected';
  note: string;
  evidence_ref: string;
  submitted_by: string;
  approved_by: string | null;
  created_at: string;
}

export interface CostRecordRow {
  id: string;
  project_id: string;
  kind: 'actual' | 'commit' | 'labor';
  work_type: string;
  amount: number;
  period: string;
  note: string;
  created_at: string;
}

export interface MetricSnapshotRow {
  id: string;
  project_id: string;
  snapshot_date: string;
  baseline_version_id: string;
  pv: number;
  ev: number;
  ac: number;
  cpi_x1000: number;
  spi_x1000: number;
  eac_opt: number;
  eac_exp: number;
  eac_pess: number;
  vac_exp: number;
  tcpi_x1000: number;
  judgment: 'normal' | 'watch' | 'action';
  below_warn_days: number;
  data_quality: number;
  created_at: string;
}

export interface CorrectiveActionRow {
  id: string;
  project_id: string;
  snapshot_id: string | null;
  judgment: string;
  cause: string;
  action: string;
  owner: string;
  due_date: string;
  decision: string;
  status: 'open' | 'closed';
  new_baseline_version_id: string | null;
  created_at: string;
}

export interface ThresholdRow {
  project_id: string;
  warn_x1000: number;
  action_x1000: number;
  eac_overrun_x1000: number;
  warn_days: number;
}

export interface AuditRow {
  id: string;
  project_id: string;
  entity: string;
  entity_id: string;
  action: string;
  actor: string;
  detail: string;
  created_at: string;
}

export type AppRole = 'admin' | 'user';

export interface AppUserRow {
  email: string;
  role: AppRole;
  display_name: string;
  is_active: number;
  created_at: string;
}
