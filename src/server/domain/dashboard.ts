// 計算結果を API DTO へ変換する。
import type {
  ActionDto,
  BaselineDto,
  DashboardDto,
  ElementDto,
  ElementListDto,
  JudgmentDto,
  ProgressEventDto,
  ProjectDto,
  SnapshotDto,
  TrendPointDto,
  WorkTypeRowDto,
} from '../../shared/types';
import type {
  CorrectiveActionRow,
  MetricSnapshotRow,
  ProgressEventRow,
  ProjectRow,
  BaselineVersionRow,
} from '../store/types';
import type { EvaluationContext, EvaluationResult } from './evm';
import { toIsoDate, parseIsoDate, addDays } from './date';

export function projectDto(project: ProjectRow): ProjectDto {
  return {
    id: project.id,
    code: project.code,
    name: project.name,
    bac: project.bac,
    plannedMonths: project.planned_months,
    startDate: project.start_date,
    asOfDate: project.as_of_date,
    status: project.status,
  };
}

export function baselineDto(baseline: BaselineVersionRow): BaselineDto {
  return {
    id: baseline.id,
    versionNo: baseline.version_no,
    label: baseline.label,
    isActive: baseline.is_active === 1,
    createdAt: baseline.created_at,
  };
}

export function judgmentDto(result: EvaluationResult): JudgmentDto {
  return {
    level: result.judgment.level,
    label: result.judgment.label,
    reasons: result.judgment.reasons,
    belowWarnDays: result.judgment.belowWarnDays,
    warnDaysRequired: result.judgment.warnDaysRequired,
    dataQuality: result.judgment.dataQuality,
  };
}

export function progressEventDto(event: ProgressEventRow, elementName: string): ProgressEventDto {
  return {
    id: event.id,
    elementId: event.element_id,
    elementName,
    eventType: event.event_type,
    quantity: event.quantity,
    occurredOn: event.occurred_on,
    status: event.status,
    note: event.note,
    evidenceRef: event.evidence_ref,
    submittedBy: event.submitted_by,
    approvedBy: event.approved_by,
    createdAt: event.created_at,
  };
}

export function actionDto(action: CorrectiveActionRow): ActionDto {
  return {
    id: action.id,
    snapshotId: action.snapshot_id,
    judgment: action.judgment,
    cause: action.cause,
    action: action.action,
    owner: action.owner,
    dueDate: action.due_date,
    decision: action.decision,
    status: action.status,
    newBaselineVersionId: action.new_baseline_version_id,
    createdAt: action.created_at,
  };
}

export function elementDto(context: EvaluationContext, result: EvaluationResult): ElementDto[] {
  return result.elements.map((evaluation) => ({
    id: evaluation.element.id,
    ifcGuid: evaluation.element.ifc_guid,
    name: evaluation.element.name,
    floor: evaluation.element.floor,
    workType: evaluation.element.work_type,
    quantity: evaluation.element.quantity,
    unit: evaluation.element.unit,
    rule: evaluation.rule,
    amount: evaluation.amount,
    evAmount: evaluation.evAmount,
    progressPct: evaluation.progressPct,
    status: evaluation.status,
    pendingEvents: evaluation.pendingEvents,
  }));
}

export function trendPoints(
  history: MetricSnapshotRow[],
  current: {
    date: string;
    pv: number;
    ev: number;
    ac: number;
    cpi: number;
    spi: number;
    judgment: 'normal' | 'watch' | 'action';
  },
): TrendPointDto[] {
  const points: TrendPointDto[] = history.map((row) => ({
    date: row.snapshot_date,
    pv: row.pv,
    ev: row.ev,
    ac: row.ac,
    cpi: row.cpi_x1000 / 1000,
    spi: row.spi_x1000 / 1000,
    judgment: row.judgment,
  }));
  const last = points[points.length - 1];
  if (!last || last.date !== current.date) points.push(current);
  return points.slice(-26);
}

export function buildDashboard(input: {
  context: EvaluationContext;
  result: EvaluationResult;
  pending: ProgressEventRow[];
  actions: CorrectiveActionRow[];
}): DashboardDto {
  const { context, result, pending, actions } = input;
  const elementNames = new Map(context.elements.map((e) => [e.id, e.name]));
  const trend: TrendPointDto[] = [];
  for (const row of context.history) {
    trend.push({
      date: row.snapshot_date,
      pv: row.pv,
      ev: row.ev,
      ac: row.ac,
      cpi: row.cpi_x1000 / 1000,
      spi: row.spi_x1000 / 1000,
      judgment: row.judgment,
    });
  }
  const currentPoint = {
    date: context.asOf,
    pv: result.metrics.pv,
    ev: result.metrics.ev,
    ac: result.metrics.ac,
    cpi: result.metrics.cpi,
    spi: result.metrics.spi,
    judgment: result.judgment.level,
  };
  if (trend.length === 0 || trend[trend.length - 1]!.date !== currentPoint.date) {
    trend.push(currentPoint);
  }

  return {
    project: projectDto(context.project),
    asOf: context.asOf,
    generatedAt: new Date().toISOString(),
    baseline: baselineDto(context.baseline),
    metrics: {
      bac: result.metrics.bac,
      pv: result.metrics.pv,
      ev: result.metrics.ev,
      ac: result.metrics.ac,
      cv: result.metrics.cv,
      sv: result.metrics.sv,
      cpi: result.metrics.cpi,
      spi: result.metrics.spi,
      eacOpt: result.metrics.eacOpt,
      eacExp: result.metrics.eacExp,
      eacPess: result.metrics.eacPess,
      vacExp: result.metrics.vacExp,
      tcpi: result.metrics.tcpi,
    },
    judgment: judgmentDto(result),
    trend: trend.slice(-26),
    workTypes: result.workTypes.map<WorkTypeRowDto>((row) => ({
      workType: row.workType,
      budget: row.budget,
      ev: row.ev,
      ac: row.ac,
      variance: row.variance,
      progressPct: row.progressPct,
      rule: row.rule,
    })),
    costBreakdown: result.costBreakdown,
    pending: {
      count: result.counts.pendingEvents,
      items: pending.map((event) =>
        progressEventDto(event, elementNames.get(event.element_id) ?? '（不明な部材）'),
      ),
    },
    actions: actions.map(actionDto),
    counts: result.counts,
    linkIntegrity: result.linkIntegrity,
  };
}

export function buildElementList(
  context: EvaluationContext,
  result: EvaluationResult,
): ElementListDto {
  return {
    elements: elementDto(context, result),
    rules: context.rules.map((rule) => ({
      workType: rule.work_type,
      rule: rule.rule_type,
      ruleVersion: rule.rule_version,
    })),
    linkIntegrity: result.linkIntegrity,
  };
}

export function snapshotDto(row: MetricSnapshotRow, baselineVersionNo: number): SnapshotDto {
  return {
    id: row.id,
    date: row.snapshot_date,
    pv: row.pv,
    ev: row.ev,
    ac: row.ac,
    cpi: row.cpi_x1000 / 1000,
    spi: row.spi_x1000 / 1000,
    judgment: row.judgment,
    baselineVersionNo,
  };
}

/** 週次のスナップショット日を返す（金曜基準）。 */
export function weeklyDates(from: string, to: string): string[] {
  const dates: string[] = [];
  let current = parseIsoDate(from);
  const end = parseIsoDate(to);
  // from が金曜でなければ次の金曜まで進める
  while (current.getUTCDay() !== 5) current = addDays(current, 1);
  while (current <= end) {
    dates.push(toIsoDate(current));
    current = addDays(current, 7);
  }
  return dates;
}
