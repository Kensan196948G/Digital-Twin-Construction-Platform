// EVM 計算エンジン（純粋関数）。
// 入力は DB 行、出力は指標・判定・明細。金額は円の整数、比率は x1000 の整数で保存する。
// 計算式は構想書 05 章の式をそのまま実装し、前提（按分・時間配賦）を doc に記録する。

import type {
  BaselineMonthRow,
  BaselineVersionRow,
  BimElementRow,
  BudgetItemRow,
  CostRecordRow,
  ElementBudgetLinkRow,
  EvRuleRow,
  MetricSnapshotRow,
  ProgressEventRow,
  ProjectRow,
  ThresholdRow,
} from '../store/types';
import { addDays, addMonths, clamp, daysBetween, monthKey, parseIsoDate, toX1000 } from './date';

export type EvRuleType = EvRuleRow['rule_type'];
export type JudgmentLevel = 'normal' | 'watch' | 'action';

export interface EvaluationContext {
  project: ProjectRow;
  baseline: BaselineVersionRow;
  baselineMonths: BaselineMonthRow[];
  budgetItems: BudgetItemRow[];
  elements: BimElementRow[];
  links: ElementBudgetLinkRow[];
  rules: EvRuleRow[];
  /** 全ステータスの進捗イベント。承認済みかつ asOf 以前のみ集計する。 */
  events: ProgressEventRow[];
  costs: CostRecordRow[];
  thresholds: ThresholdRow;
  /** asOf より前のスナップショット（昇順）。判定の継続日数に使う。 */
  history: MetricSnapshotRow[];
  asOf: string;
}

export interface ElementEvaluation {
  element: BimElementRow;
  rule: EvRuleType;
  amount: number;
  evAmount: number;
  progressPct: number;
  status: 'not_started' | 'in_progress' | 'complete';
  pendingEvents: number;
  hasLinks: boolean;
}

export interface WorkTypeEvaluation {
  workType: string;
  budget: number;
  ev: number;
  ac: number;
  variance: number;
  progressPct: number;
  rule: EvRuleType;
}

export interface Metrics {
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

export interface Judgment {
  level: JudgmentLevel;
  label: string;
  reasons: string[];
  belowWarnDays: number;
  warnDaysRequired: number;
  dataQuality: { flagged: boolean; reasons: string[] };
}

export interface EvaluationResult {
  metrics: Metrics;
  judgment: Judgment;
  elements: ElementEvaluation[];
  workTypes: WorkTypeEvaluation[];
  costBreakdown: { actual: number; commitAdjusted: number; labor: number; estimatedRatio: number };
  linkIntegrity: { linkedBudgetAmount: number; linkRatePct: number; brokenLinks: string[] };
  counts: {
    elements: number;
    approvedEvents: number;
    pendingEvents: number;
    snapshots: number;
  };
  baselineMonths: BaselineMonthRow[];
}

export const JUDGMENT_LABEL: Record<JudgmentLevel, string> = {
  normal: '計画どおり',
  watch: '要注意',
  action: '要対策',
};

function round(value: number): number {
  return Math.round(value);
}

/** 設計上の既定値。判定閾値はマスタ（project_thresholds）で上書きできる。 */
export const DEFAULT_THRESHOLDS = {
  warnX1000: 950,
  actionX1000: 900,
  eacOverrunX1000: 50,
  warnDays: 14,
};

export function pickRule(rules: EvRuleRow[], workType: string, asOf: string): EvRuleType {
  const candidates = rules
    .filter((r) => r.work_type === workType && r.effective_from <= asOf)
    .sort((a, b) => b.rule_version - a.rule_version);
  return candidates[0]?.rule_type ?? '0_100';
}

/** ベースラインの月次PVから asOf 時点のPVを求める。月内は日割り。 */
export function computePv(months: BaselineMonthRow[], startDate: string, asOf: string): number {
  const start = parseIsoDate(startDate);
  const at = parseIsoDate(asOf);
  let pv = 0;
  for (const month of months) {
    const from = addMonths(start, month.month_index - 1);
    const to = addMonths(start, month.month_index);
    if (at >= to) {
      pv += month.pv_amount;
    } else if (at >= from) {
      const span = daysBetween(from, to);
      const elapsed = daysBetween(from, addDays(at, 1));
      pv += round((month.pv_amount * elapsed) / span);
    }
  }
  return pv;
}

/** 非部材予算（仮設・共通費）の時間按分率。 */
export function timeProgress(startDate: string, plannedMonths: number, asOf: string): number {
  const start = parseIsoDate(startDate);
  const end = addMonths(start, plannedMonths);
  const total = daysBetween(start, end);
  if (total <= 0) return 0;
  const elapsed = clamp(daysBetween(start, addDays(parseIsoDate(asOf), 1)), 0, total);
  return elapsed / total;
}

/** 1部材の進捗率（0〜100）。完了イベントが最優先。 */
export function computeProgressPct(
  element: BimElementRow,
  events: ProgressEventRow[],
  rule: EvRuleType,
): number {
  if (rule === 'milestone') {
    // MVP ではマイルストンは「完了で100%」として扱う（段階割合は Backlog）。
    return events.some((e) => e.event_type === 'complete') ? 100 : 0;
  }
  if (events.some((e) => e.event_type === 'complete')) return 100;
  if (rule === '50_50') {
    return events.some((e) => e.event_type === 'start') ? 50 : 0;
  }
  if (rule === 'quantity') {
    if (element.quantity <= 0) return 0;
    const qty = events
      .filter((e) => e.event_type === 'quantity')
      .reduce((sum, e) => sum + (e.quantity ?? 0), 0);
    return clamp(round((qty / element.quantity) * 100), 0, 100);
  }
  return 0;
}

function linkAmounts(
  elements: BimElementRow[],
  links: ElementBudgetLinkRow[],
  budgetItems: BudgetItemRow[],
): {
  amountByElement: Map<string, number>;
  linkSumByBudget: Map<string, number>;
  elementsWithLinks: Set<string>;
} {
  const itemById = new Map(budgetItems.map((b) => [b.id, b]));
  const amountByElement = new Map<string, number>();
  const linkSumByBudget = new Map<string, number>();
  const elementsWithLinks = new Set<string>();
  for (const element of elements) {
    const own = links.filter((l) => l.element_id === element.id);
    if (own.length > 0) elementsWithLinks.add(element.id);
    let amount = 0;
    for (const link of own) {
      const item = itemById.get(link.budget_item_id);
      if (!item) continue;
      amount += (item.amount * link.allocation_pct) / 100;
    }
    amountByElement.set(element.id, round(amount));
  }
  for (const link of links) {
    linkSumByBudget.set(
      link.budget_item_id,
      (linkSumByBudget.get(link.budget_item_id) ?? 0) + link.allocation_pct,
    );
  }
  return { amountByElement, linkSumByBudget, elementsWithLinks };
}

/** 与えられたコンテキストから指標・判定・明細を計算する。 */
export function evaluate(ctx: EvaluationContext): EvaluationResult {
  const { project, asOf } = ctx;
  const approved = ctx.events.filter((e) => e.status === 'approved' && e.occurred_on <= asOf);
  const pending = ctx.events.filter((e) => e.status === 'pending' && e.occurred_on <= asOf);
  const monthLimit = monthKey(parseIsoDate(asOf));
  const costs = ctx.costs.filter((c) => c.period <= monthLimit);

  const pv = computePv(ctx.baselineMonths, project.start_date, asOf);
  const timeRatio = timeProgress(project.start_date, project.planned_months, asOf);
  const { amountByElement, linkSumByBudget, elementsWithLinks } = linkAmounts(
    ctx.elements,
    ctx.links,
    ctx.budgetItems,
  );

  const eventsByElement = new Map<string, ProgressEventRow[]>();
  for (const event of approved) {
    const list = eventsByElement.get(event.element_id) ?? [];
    list.push(event);
    eventsByElement.set(event.element_id, list);
  }
  const pendingByElement = new Map<string, number>();
  for (const event of pending) {
    pendingByElement.set(event.element_id, (pendingByElement.get(event.element_id) ?? 0) + 1);
  }

  const elementEvaluations: ElementEvaluation[] = ctx.elements.map((element) => {
    const rule = pickRule(ctx.rules, element.work_type, asOf);
    const events = eventsByElement.get(element.id) ?? [];
    const progressPct = computeProgressPct(element, events, rule);
    const amount = amountByElement.get(element.id) ?? 0;
    const evAmount = round((amount * progressPct) / 100);
    const hasLinks = elementsWithLinks.has(element.id);
    return {
      element,
      rule,
      amount,
      evAmount,
      progressPct,
      status: progressPct >= 100 ? 'complete' : progressPct > 0 ? 'in_progress' : 'not_started',
      pendingEvents: pendingByElement.get(element.id) ?? 0,
      hasLinks,
    };
  });

  // 部材に紐づかない予算は時間按分でEV計上する（構想書 09章）。
  const nonElementByWorkType = new Map<string, number>();
  const elementBudgetByWorkType = new Map<string, number>();
  let nonElementBudget = 0;
  for (const item of ctx.budgetItems) {
    if (item.is_non_element === 1) {
      nonElementBudget += item.amount;
      nonElementByWorkType.set(
        item.work_type,
        (nonElementByWorkType.get(item.work_type) ?? 0) + item.amount,
      );
    } else {
      elementBudgetByWorkType.set(
        item.work_type,
        (elementBudgetByWorkType.get(item.work_type) ?? 0) + item.amount,
      );
    }
  }

  const evByWorkType = new Map<string, number>();
  for (const evaluation of elementEvaluations) {
    const workType = evaluation.element.work_type;
    evByWorkType.set(workType, (evByWorkType.get(workType) ?? 0) + evaluation.evAmount);
  }
  for (const [workType, amount] of nonElementByWorkType) {
    evByWorkType.set(workType, (evByWorkType.get(workType) ?? 0) + round(amount * timeRatio));
  }

  const ev =
    elementEvaluations.reduce((sum, e) => sum + e.evAmount, 0) +
    round(nonElementBudget * timeRatio);

  const actual = costs.filter((c) => c.kind === 'actual').reduce((s, c) => s + c.amount, 0);
  const labor = costs.filter((c) => c.kind === 'labor').reduce((s, c) => s + c.amount, 0);
  let commitAdjusted = 0;
  for (const cost of costs.filter((c) => c.kind === 'commit')) {
    const evForType = evByWorkType.get(cost.work_type) ?? 0;
    const budgetForType = elementBudgetByWorkType.get(cost.work_type) ?? 0;
    const ratio = budgetForType > 0 ? clamp(evForType / budgetForType, 0, 1) : 0;
    commitAdjusted += round(cost.amount * ratio);
  }
  const ac = actual + labor + commitAdjusted;

  const cpi = ac > 0 ? ev / ac : 0;
  const spi = pv > 0 ? ev / pv : 0;
  const eacOpt = ac + Math.max(0, project.bac - ev);
  const eacExp = cpi > 0 ? round(project.bac / cpi) : eacOpt;
  const denom = cpi * spi;
  const eacPess = denom > 0 ? ac + round(Math.max(0, project.bac - ev) / denom) : eacExp;
  const vacExp = project.bac - eacExp;
  const tcpi = project.bac - ac > 0 ? (project.bac - ev) / (project.bac - ac) : 0;

  const metrics: Metrics = {
    bac: project.bac,
    pv,
    ev,
    ac,
    cv: ev - ac,
    sv: ev - pv,
    cpi,
    spi,
    eacOpt,
    eacExp,
    eacPess,
    vacExp,
    tcpi,
  };

  // 工種別集計（ACは原価レコードの工種にそのまま割り当てる）
  const workTypes = new Map<string, WorkTypeEvaluation>();
  for (const item of ctx.budgetItems) {
    const current = workTypes.get(item.work_type) ?? {
      workType: item.work_type,
      budget: 0,
      ev: 0,
      ac: 0,
      variance: 0,
      progressPct: 0,
      rule: pickRule(ctx.rules, item.work_type, asOf),
    };
    current.budget += item.amount;
    workTypes.set(item.work_type, current);
  }
  for (const [workType, value] of evByWorkType) {
    const current = workTypes.get(workType);
    if (current) current.ev = value;
  }
  for (const cost of costs) {
    const current = workTypes.get(cost.work_type);
    if (current) {
      if (cost.kind === 'commit') {
        const evForType = evByWorkType.get(cost.work_type) ?? 0;
        const budgetForType = elementBudgetByWorkType.get(cost.work_type) ?? 0;
        const ratio = budgetForType > 0 ? clamp(evForType / budgetForType, 0, 1) : 0;
        current.ac += round(cost.amount * ratio);
      } else {
        current.ac += cost.amount;
      }
    }
  }
  const workTypeRows = [...workTypes.values()]
    .map((row) => ({
      ...row,
      variance: row.ev - row.ac,
      progressPct: row.budget > 0 ? round((row.ev / row.budget) * 100) : 0,
    }))
    .sort((a, b) => b.budget - a.budget);

  // 紐づけ率（予算金額ベース）。予算項目ごとの按分率合計が100%であることを検証する。
  let linkedBudgetAmount = 0;
  const brokenLinks: string[] = [];
  for (const item of ctx.budgetItems) {
    if (item.is_non_element === 1) continue;
    const pct = linkSumByBudget.get(item.id) ?? 0;
    if (pct === 0) {
      brokenLinks.push(`予算 ${item.code} ${item.name} が部材に紐づいていません`);
      continue;
    }
    if (pct !== 100) {
      brokenLinks.push(`予算 ${item.code} ${item.name} の按分率合計が${pct}%です`);
    }
    linkedBudgetAmount += round(item.amount * clamp(pct / 100, 0, 1));
  }
  for (const evaluation of elementEvaluations) {
    if (!evaluation.hasLinks) {
      brokenLinks.push(`部材 ${evaluation.element.name} に予算が紐づいていません`);
    }
  }

  const thresholds = ctx.thresholds;
  const warnRatio = thresholds.warn_x1000 / 1000;
  const overrunRatio = thresholds.eac_overrun_x1000 / 1000;
  const level = judgeLevel(metrics, thresholds);
  const belowWarn = cpi < warnRatio || spi < warnRatio;
  const belowWarnDays = belowWarn ? countBelowWarnDays(ctx.history, asOf, warnRatio) : 0;
  const finalLevel: JudgmentLevel =
    level === 'action'
      ? 'action'
      : belowWarn && belowWarnDays >= thresholds.warn_days
        ? 'watch'
        : 'normal';

  const estimatedRatio = ac > 0 ? (labor + commitAdjusted) / ac : 0;
  const dqReasons: string[] = [];
  if (pending.length > 5) dqReasons.push(`未承認の完了確定が${pending.length}件あります`);
  if (estimatedRatio >= 0.5) dqReasons.push('推定AC（労務・コミット補正）の比率が50%以上です');
  if (brokenLinks.length > 0)
    dqReasons.push(`部材と予算の紐づけに不整合が${brokenLinks.length}件あります`);

  const reasons = buildReasons(finalLevel, metrics, thresholds, belowWarnDays, overrunRatio);

  return {
    metrics,
    judgment: {
      level: finalLevel,
      label: JUDGMENT_LABEL[finalLevel],
      reasons,
      belowWarnDays,
      warnDaysRequired: thresholds.warn_days,
      dataQuality: { flagged: dqReasons.length > 0, reasons: dqReasons },
    },
    elements: elementEvaluations,
    workTypes: workTypeRows,
    costBreakdown: { actual, commitAdjusted, labor, estimatedRatio },
    linkIntegrity: {
      linkedBudgetAmount,
      linkRatePct: project.bac > 0 ? round((linkedBudgetAmount / project.bac) * 100) : 0,
      brokenLinks,
    },
    counts: {
      elements: ctx.elements.length,
      approvedEvents: approved.length,
      pendingEvents: pending.length,
      snapshots: ctx.history.length,
    },
    baselineMonths: ctx.baselineMonths,
  };
}

function judgeLevel(metrics: Metrics, thresholds: ThresholdRow): JudgmentLevel {
  const actionRatio = thresholds.action_x1000 / 1000;
  const overrunRatio = thresholds.eac_overrun_x1000 / 1000;
  if (metrics.cpi < actionRatio || metrics.spi < actionRatio) return 'action';
  if (metrics.bac > 0 && metrics.eacExp > metrics.bac * (1 + overrunRatio)) return 'action';
  const warnRatio = thresholds.warn_x1000 / 1000;
  if (metrics.cpi < warnRatio || metrics.spi < warnRatio) return 'watch';
  return 'normal';
}

function countBelowWarnDays(history: MetricSnapshotRow[], asOf: string, warnRatio: number): number {
  if (history.length === 0) return 1;
  const sorted = [...history].sort((a, b) => (a.snapshot_date < b.snapshot_date ? -1 : 1));
  let index = sorted.length - 1;
  if (
    sorted[index]!.cpi_x1000 / 1000 >= warnRatio &&
    sorted[index]!.spi_x1000 / 1000 >= warnRatio
  ) {
    return 1;
  }
  let earliest = sorted[index]!.snapshot_date;
  while (index >= 0) {
    const row = sorted[index]!;
    const below = row.cpi_x1000 / 1000 < warnRatio || row.spi_x1000 / 1000 < warnRatio;
    if (!below) break;
    earliest = row.snapshot_date;
    index -= 1;
  }
  return Math.max(1, daysBetween(parseIsoDate(earliest), parseIsoDate(asOf)) + 1);
}

function formatRatio(value: number): string {
  return value.toFixed(2);
}

function formatOku(yen: number): string {
  return `${(yen / 100_000_000).toFixed(1)}億円`;
}

function buildReasons(
  level: JudgmentLevel,
  metrics: Metrics,
  thresholds: ThresholdRow,
  belowWarnDays: number,
  overrunRatio: number,
): string[] {
  const reasons: string[] = [];
  const actionRatio = thresholds.action_x1000 / 1000;
  const warnRatio = thresholds.warn_x1000 / 1000;
  if (level === 'action') {
    if (metrics.cpi < actionRatio) {
      reasons.push(`CPI ${formatRatio(metrics.cpi)} が要対策閾値 ${formatRatio(actionRatio)} 未満`);
    }
    if (metrics.spi < actionRatio) {
      reasons.push(`SPI ${formatRatio(metrics.spi)} が要対策閾値 ${formatRatio(actionRatio)} 未満`);
    }
    if (metrics.bac > 0 && metrics.eacExp > metrics.bac * (1 + overrunRatio)) {
      reasons.push(
        `標準EAC ${formatOku(metrics.eacExp)} がBACの${(overrunRatio * 100).toFixed(0)}%超`,
      );
    }
    if (metrics.cpi < actionRatio || metrics.spi < actionRatio) {
      reasons.push(`不足分は${formatOku(Math.abs(metrics.sv))}（金額換算）`);
    }
  } else if (level === 'watch') {
    reasons.push(
      `CPI/SPI が要注意閾値 ${formatRatio(warnRatio)} 未満で${belowWarnDays}日継続（${thresholds.warn_days}日以上で要注意）`,
    );
  } else {
    reasons.push(
      `CPI ${formatRatio(metrics.cpi)} / SPI ${formatRatio(metrics.spi)} は閾値 ${formatRatio(warnRatio)} 以上`,
    );
    if (belowWarnDays > 1 && belowWarnDays < thresholds.warn_days) {
      reasons.push(`0.95未満が${belowWarnDays}日継続。要注意判定には${thresholds.warn_days}日必要`);
    }
  }
  if (metrics.tcpi > 1.1) {
    reasons.push(
      `TCPI ${formatRatio(metrics.tcpi)} が1.10超（現場努力だけでは届かない補助シグナル）`,
    );
  }
  return reasons;
}

export function toSnapshotRow(
  projectId: string,
  baselineId: string,
  asOf: string,
  result: EvaluationResult,
  createdAt: string,
): Omit<MetricSnapshotRow, 'id'> {
  const { metrics, judgment } = result;
  return {
    project_id: projectId,
    snapshot_date: asOf,
    baseline_version_id: baselineId,
    pv: metrics.pv,
    ev: metrics.ev,
    ac: metrics.ac,
    cpi_x1000: toX1000(metrics.cpi),
    spi_x1000: toX1000(metrics.spi),
    eac_opt: metrics.eacOpt,
    eac_exp: metrics.eacExp,
    eac_pess: metrics.eacPess,
    vac_exp: metrics.vacExp,
    tcpi_x1000: toX1000(metrics.tcpi),
    judgment: judgment.level,
    below_warn_days: judgment.belowWarnDays,
    data_quality: judgment.dataQuality.flagged ? 1 : 0,
    created_at: createdAt,
  };
}
