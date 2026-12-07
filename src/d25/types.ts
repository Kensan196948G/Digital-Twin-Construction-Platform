/**
 * Drawing-to-5D プロジェクトJSON（schema "d25/1.0"）の型。
 * 仕様: docs/spec/D25-DD-001 DD-02/DD-03。金額は百万円（number）、日付はISO 8601。
 * DOM・Node固有APIに依存しない（Web Workerでも動く）。
 */
export const SCHEMA_VERSION = 'd25/1.0' as const;

export type EvRule = 'qty' | 'zero100' | 'fifty';
export type Unit = 'm3' | 'm2' | 'm' | 'ea' | 'unit';
export type ProgressEvent = 'start' | 'complete' | 'quantity';
export type ProgressState = 'pending' | 'approved' | 'rejected' | 'cancelled';
export type Level = 'good' | 'warn' | 'bad';
export type Certainty = '確定値' | '推定を含む' | '参考値';
export type AuditType =
  | '取り込み'
  | 'AI確認'
  | '起票'
  | '承認'
  | '却下'
  | '対策'
  | 'ベースライン'
  | '再計算'
  | '按分'
  | '役割切替';
export type Role = 'site-staff' | 'owner' | 'cost' | 'dx' | 'viewer';

export interface WorkType {
  code: string;
  name: string;
  rule: EvRule;
  unit: Unit;
}

export interface Section {
  /** 施工区分ID（^[A-Z]\d{2}-[A-Z]{2,4}-[A-Z]$） */
  id: string;
  workType: string;
  /** 測点範囲 [開始m, 終了m] */
  sta: [number, number];
  qty: number;
  unit: Unit;
  /** 施工区分単位のEV規則の上書き（REQ-F-12）。未指定なら工種の規則 */
  evRule?: EvRule;
  ifcClass?: string;
  modelVer?: string;
}

export interface BudgetItem {
  id: string;
  code: string;
  /** 百万円 */
  amount: number;
  /** false＝区分外（共通費） */
  inScope: boolean;
}

export interface Allocation {
  itemId: string;
  sectionId: string;
  /** 0〜100。科目内で合計100 */
  rate: number;
  method: 'length' | 'qty';
}

export interface BaselineRow {
  sectionId: string;
  /** 工期の1か月目を1とする月番号 */
  m: number;
  /** その月末時点の累計PV（百万円） */
  pv: number;
}

export interface Baseline {
  ver: string;
  bac: number;
  rows: BaselineRow[];
  model: string;
  approvedBy: string | null;
  state: 'shared' | 'published' | 'archived';
}

export interface Progress {
  id: string;
  sectionId: string;
  event: ProgressEvent;
  qty: number;
  evBefore: number;
  evAfter: number;
  state: ProgressState;
  by: string;
  approver: string | null;
  evidence?: { kind: string; memo?: string; file?: string };
  at: string;
}

export interface Cost {
  workType: string;
  /** YYYY-MM */
  month: string;
  actual: number;
  commit: number;
  labor: number;
}

export interface Snapshot {
  at: string;
  reason: 'approve' | 'recalc' | 'daily';
  pv: number;
  ev: number;
  ac: number;
  cpi: number | null;
  spi: number | null;
  eac: number | null;
  tcpi: number | null;
  level: Level;
  baseline: string;
  model: string;
  detail?: Record<string, number>;
}

export interface AuditRecord {
  seq: number;
  at: string;
  actor: string;
  role: Role;
  type: AuditType;
  target?: string;
  before?: unknown;
  after?: unknown;
  basis?: string;
  prev: string;
  hash: string;
}

export interface Countermeasure {
  id: string;
  cause: string;
  action: string;
  owner: string;
  /** YYYY-MM-DD */
  due: string;
  decision: string;
  at: string;
}

export interface Site {
  schema: typeof SCHEMA_VERSION;
  site: {
    code: string;
    name: string;
    type: 'river' | 'development' | 'road' | 'coast';
    datum: string;
    /** YYYY-MM-DD */
    asOf: string;
    period: { start: string; end: string };
  };
  versions: { model: string; baseline: string };
  workTypes: WorkType[];
  sections: Section[];
  budget: { items: BudgetItem[]; allocations: Allocation[] };
  baselines: Baseline[];
  progress: Progress[];
  costs: Cost[];
  snapshots: Snapshot[];
  countermeasures?: Countermeasure[];
  audit: AuditRecord[];
}
