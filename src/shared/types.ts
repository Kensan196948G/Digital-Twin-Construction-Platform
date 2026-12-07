// クライアントとサーバーで共有する API 型定義。

export type Judgment = 'normal' | 'watch' | 'action';
export type EventType = 'start' | 'complete' | 'quantity';
export type EventStatus = 'pending' | 'approved' | 'rejected';
export type CostKind = 'actual' | 'commit' | 'labor';
export type EvRuleType = '0_100' | '50_50' | 'quantity' | 'milestone';

export interface ApiError {
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

export interface ProjectDto {
  id: string;
  code: string;
  name: string;
  bac: number;
  plannedMonths: number;
  startDate: string;
  asOfDate: string;
  status: string;
}

export interface BaselineDto {
  id: string;
  versionNo: number;
  label: string;
  isActive: boolean;
  createdAt: string;
}

export interface MetricsDto {
  bac: number;
  pv: number;
  ev: number;
  ac: number;
  cv: number;
  sv: number;
  cpi: number;
  spi: number;
  eacOpt: number;
  eacExp: number;
  eacPess: number;
  vacExp: number;
  tcpi: number;
}

export interface JudgmentDto {
  level: Judgment;
  label: string;
  reasons: string[];
  belowWarnDays: number;
  warnDaysRequired: number;
  dataQuality: {
    flagged: boolean;
    reasons: string[];
  };
}

export interface TrendPointDto {
  date: string;
  pv: number;
  ev: number;
  ac: number;
  cpi: number;
  spi: number;
  judgment: Judgment;
}

export interface WorkTypeRowDto {
  workType: string;
  budget: number;
  ev: number;
  ac: number;
  variance: number;
  progressPct: number;
  rule: EvRuleType;
}

export interface CostBreakdownDto {
  actual: number;
  commitAdjusted: number;
  labor: number;
  estimatedRatio: number;
}

export interface ElementDto {
  id: string;
  ifcGuid: string;
  name: string;
  floor: string;
  workType: string;
  quantity: number;
  unit: string;
  rule: EvRuleType;
  amount: number;
  evAmount: number;
  progressPct: number;
  status: 'not_started' | 'in_progress' | 'complete';
  pendingEvents: number;
}

export interface ProgressEventDto {
  id: string;
  elementId: string;
  elementName: string;
  eventType: EventType;
  quantity: number | null;
  occurredOn: string;
  status: EventStatus;
  note: string;
  evidenceRef: string;
  submittedBy: string;
  approvedBy: string | null;
  createdAt: string;
}

export interface ActionDto {
  id: string;
  snapshotId: string | null;
  judgment: string;
  cause: string;
  action: string;
  owner: string;
  dueDate: string;
  decision: string;
  status: 'open' | 'closed';
  newBaselineVersionId: string | null;
  createdAt: string;
}

export interface DashboardDto {
  project: ProjectDto;
  asOf: string;
  generatedAt: string;
  baseline: BaselineDto;
  metrics: MetricsDto;
  judgment: JudgmentDto;
  trend: TrendPointDto[];
  workTypes: WorkTypeRowDto[];
  costBreakdown: CostBreakdownDto;
  pending: {
    count: number;
    items: ProgressEventDto[];
  };
  actions: ActionDto[];
  counts: {
    elements: number;
    approvedEvents: number;
    pendingEvents: number;
    snapshots: number;
  };
  linkIntegrity: {
    linkedBudgetAmount: number;
    linkRatePct: number;
    brokenLinks: string[];
  };
}

export interface ElementListDto {
  elements: ElementDto[];
  rules: Array<{ workType: string; rule: EvRuleType; ruleVersion: number }>;
  linkIntegrity: {
    linkedBudgetAmount: number;
    linkRatePct: number;
    brokenLinks: string[];
  };
}

export interface SnapshotDto {
  id: string;
  date: string;
  pv: number;
  ev: number;
  ac: number;
  cpi: number;
  spi: number;
  judgment: Judgment;
  baselineVersionNo: number;
}

export interface AuditEntryDto {
  id: string;
  entity: string;
  entityId: string;
  action: string;
  actor: string;
  detail: string;
  createdAt: string;
}

export interface MeDto {
  authenticated: true;
  user: string;
  email: string;
  role: 'admin' | 'user';
  authMode: 'password' | 'access';
  appEnv: string;
  demoMode: boolean;
}

export interface LoginResponse {
  ok: true;
}

export interface CreateActionResult {
  action: ActionDto;
  dashboard: DashboardDto;
}

export interface BaselineResult {
  baseline: BaselineDto;
  dashboard: DashboardDto;
}
