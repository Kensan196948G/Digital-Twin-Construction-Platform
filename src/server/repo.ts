// データアクセス層。SQL は PostgreSQL / D1(SQLite) の共通部分だけを使う。
import type {
  AuditRow,
  BaselineMonthRow,
  BaselineVersionRow,
  BimElementRow,
  BudgetItemRow,
  CostRecordRow,
  CorrectiveActionRow,
  Db,
  DbStatement,
  ElementBudgetLinkRow,
  EvRuleRow,
  MetricSnapshotRow,
  ProgressEventRow,
  ProjectRow,
  ThresholdRow,
} from './store/types';
import { DEFAULT_THRESHOLDS, type EvaluationContext } from './domain/evm';
import { nowIso } from './domain/date';

export function newId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID()}`;
}

export async function listProjects(db: Db): Promise<ProjectRow[]> {
  return db.all<ProjectRow>('SELECT * FROM projects ORDER BY code ASC');
}

export async function getProject(db: Db, idOrCode: string): Promise<ProjectRow | null> {
  const rows = await db.all<ProjectRow>('SELECT * FROM projects WHERE id = ? OR code = ? LIMIT 1', [
    idOrCode,
    idOrCode,
  ]);
  return rows[0] ?? null;
}

export async function getActiveBaseline(
  db: Db,
  projectId: string,
): Promise<BaselineVersionRow | null> {
  const rows = await db.all<BaselineVersionRow>(
    'SELECT * FROM baseline_versions WHERE project_id = ? AND is_active = 1 LIMIT 1',
    [projectId],
  );
  return rows[0] ?? null;
}

export async function getBaselineMonths(db: Db, baselineId: string): Promise<BaselineMonthRow[]> {
  return db.all<BaselineMonthRow>(
    'SELECT * FROM baseline_months WHERE baseline_id = ? ORDER BY month_index ASC',
    [baselineId],
  );
}

export async function getThresholds(db: Db, projectId: string): Promise<ThresholdRow> {
  const rows = await db.all<ThresholdRow>(
    'SELECT * FROM project_thresholds WHERE project_id = ? LIMIT 1',
    [projectId],
  );
  return (
    rows[0] ?? {
      project_id: projectId,
      warn_x1000: DEFAULT_THRESHOLDS.warnX1000,
      action_x1000: DEFAULT_THRESHOLDS.actionX1000,
      eac_overrun_x1000: DEFAULT_THRESHOLDS.eacOverrunX1000,
      warn_days: DEFAULT_THRESHOLDS.warnDays,
    }
  );
}

export async function getSnapshots(
  db: Db,
  projectId: string,
  limit = 200,
): Promise<MetricSnapshotRow[]> {
  const rows = await db.all<MetricSnapshotRow>(
    'SELECT * FROM metric_snapshots WHERE project_id = ? ORDER BY snapshot_date DESC LIMIT ?',
    [projectId, limit],
  );
  return rows.reverse();
}

export async function getAudit(db: Db, projectId: string, limit = 50): Promise<AuditRow[]> {
  return db.all<AuditRow>(
    'SELECT * FROM audit_log WHERE project_id = ? ORDER BY created_at DESC LIMIT ?',
    [projectId, limit],
  );
}

export async function getActions(db: Db, projectId: string): Promise<CorrectiveActionRow[]> {
  return db.all<CorrectiveActionRow>(
    'SELECT * FROM corrective_actions WHERE project_id = ? ORDER BY created_at DESC LIMIT 20',
    [projectId],
  );
}

export async function getPendingEvents(db: Db, projectId: string): Promise<ProgressEventRow[]> {
  return db.all<ProgressEventRow>(
    "SELECT * FROM progress_events WHERE project_id = ? AND status = 'pending' ORDER BY occurred_on DESC, created_at DESC",
    [projectId],
  );
}

export async function getEvent(db: Db, eventId: string): Promise<ProgressEventRow | null> {
  const rows = await db.all<ProgressEventRow>('SELECT * FROM progress_events WHERE id = ?', [
    eventId,
  ]);
  return rows[0] ?? null;
}

export async function listElements(db: Db, projectId: string): Promise<BimElementRow[]> {
  return db.all<BimElementRow>(
    'SELECT * FROM bim_elements WHERE project_id = ? ORDER BY work_type ASC, name ASC',
    [projectId],
  );
}

/** ダッシュボード計算に必要な全行を読み込む。 */
export async function loadEvaluationContext(
  db: Db,
  project: ProjectRow,
  asOf: string,
): Promise<EvaluationContext> {
  const baseline = await getActiveBaseline(db, project.id);
  if (!baseline) throw new Error('active baseline not found');
  const [baselineMonths, budgetItems, elements, links, rules, events, costs, thresholds, history] =
    await Promise.all([
      getBaselineMonths(db, baseline.id),
      db.all<BudgetItemRow>('SELECT * FROM budget_items WHERE project_id = ? ORDER BY code ASC', [
        project.id,
      ]),
      listElements(db, project.id),
      db.all<ElementBudgetLinkRow>(
        'SELECT l.* FROM element_budget_links l JOIN bim_elements e ON e.id = l.element_id WHERE e.project_id = ?',
        [project.id],
      ),
      db.all<EvRuleRow>('SELECT * FROM ev_rules WHERE project_id = ? ORDER BY work_type ASC', [
        project.id,
      ]),
      db.all<ProgressEventRow>('SELECT * FROM progress_events WHERE project_id = ?', [project.id]),
      db.all<CostRecordRow>('SELECT * FROM cost_records WHERE project_id = ?', [project.id]),
      getThresholds(db, project.id),
      db.all<MetricSnapshotRow>(
        'SELECT * FROM metric_snapshots WHERE project_id = ? AND snapshot_date < ? ORDER BY snapshot_date ASC',
        [project.id, asOf],
      ),
    ]);

  return {
    project,
    baseline,
    baselineMonths,
    budgetItems,
    elements,
    links,
    rules,
    events,
    costs,
    thresholds,
    history,
    asOf,
  };
}

export async function insertProgressEvent(db: Db, row: ProgressEventRow): Promise<void> {
  await db.run(
    `INSERT INTO progress_events
     (id, project_id, element_id, event_type, quantity, occurred_on, status, note, evidence_ref, submitted_by, approved_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      row.id,
      row.project_id,
      row.element_id,
      row.event_type,
      row.quantity,
      row.occurred_on,
      row.status,
      row.note,
      row.evidence_ref,
      row.submitted_by,
      row.approved_by,
      row.created_at,
    ],
  );
}

export async function setEventStatus(
  db: Db,
  eventId: string,
  status: 'approved' | 'rejected',
  approvedBy: string,
): Promise<void> {
  await db.run('UPDATE progress_events SET status = ?, approved_by = ? WHERE id = ?', [
    status,
    approvedBy,
    eventId,
  ]);
}

export async function insertCost(db: Db, row: CostRecordRow): Promise<void> {
  await db.run(
    `INSERT INTO cost_records (id, project_id, kind, work_type, amount, period, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      row.id,
      row.project_id,
      row.kind,
      row.work_type,
      row.amount,
      row.period,
      row.note,
      row.created_at,
    ],
  );
}

export async function upsertSnapshot(db: Db, row: MetricSnapshotRow): Promise<void> {
  await db.run(
    `INSERT INTO metric_snapshots
     (id, project_id, snapshot_date, baseline_version_id, pv, ev, ac, cpi_x1000, spi_x1000, eac_opt, eac_exp, eac_pess, vac_exp, tcpi_x1000, judgment, below_warn_days, data_quality, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (project_id, snapshot_date) DO UPDATE SET
       baseline_version_id = excluded.baseline_version_id,
       pv = excluded.pv,
       ev = excluded.ev,
       ac = excluded.ac,
       cpi_x1000 = excluded.cpi_x1000,
       spi_x1000 = excluded.spi_x1000,
       eac_opt = excluded.eac_opt,
       eac_exp = excluded.eac_exp,
       eac_pess = excluded.eac_pess,
       vac_exp = excluded.vac_exp,
       tcpi_x1000 = excluded.tcpi_x1000,
       judgment = excluded.judgment,
       below_warn_days = excluded.below_warn_days,
       data_quality = excluded.data_quality,
       created_at = excluded.created_at`,
    [
      row.id,
      row.project_id,
      row.snapshot_date,
      row.baseline_version_id,
      row.pv,
      row.ev,
      row.ac,
      row.cpi_x1000,
      row.spi_x1000,
      row.eac_opt,
      row.eac_exp,
      row.eac_pess,
      row.vac_exp,
      row.tcpi_x1000,
      row.judgment,
      row.below_warn_days,
      row.data_quality,
      row.created_at,
    ],
  );
}

export async function insertAction(db: Db, row: CorrectiveActionRow): Promise<void> {
  await db.run(
    `INSERT INTO corrective_actions
     (id, project_id, snapshot_id, judgment, cause, action, owner, due_date, decision, status, new_baseline_version_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      row.id,
      row.project_id,
      row.snapshot_id,
      row.judgment,
      row.cause,
      row.action,
      row.owner,
      row.due_date,
      row.decision,
      row.status,
      row.new_baseline_version_id,
      row.created_at,
    ],
  );
}

export async function insertAudit(
  db: Db,
  input: {
    projectId: string;
    entity: string;
    entityId: string;
    action: string;
    actor: string;
    detail?: string;
  },
): Promise<void> {
  await db.run(
    `INSERT INTO audit_log (id, project_id, entity, entity_id, action, actor, detail, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      newId('audit'),
      input.projectId,
      input.entity,
      input.entityId,
      input.action,
      input.actor,
      input.detail ?? '',
      nowIso(),
    ],
  );
}

export async function getBaselineVersion(db: Db, projectId: string): Promise<BaselineVersionRow> {
  const baseline = await getActiveBaseline(db, projectId);
  if (!baseline) throw new Error('active baseline not found');
  return baseline;
}

/** 再ベースライン: 現行版をコピーし、指定月のPVを差し替えた新版を作る。 */
export async function createBaselineVersion(
  db: Db,
  project: ProjectRow,
  input: {
    label: string;
    adjustments: Array<{ monthIndex: number; pvAmount: number }>;
    actor: string;
  },
): Promise<BaselineVersionRow> {
  const active = await getActiveBaseline(db, project.id);
  if (!active) throw new Error('active baseline not found');
  const months = await getBaselineMonths(db, active.id);
  const versionNo = active.version_no + 1;
  const now = nowIso();
  const next: BaselineVersionRow = {
    id: newId('bl'),
    project_id: project.id,
    version_no: versionNo,
    label: input.label,
    is_active: 1,
    created_at: now,
    approved_by: input.actor,
  };
  const adjusted = months.map((month) => {
    const change = input.adjustments.find((a) => a.monthIndex === month.month_index);
    return {
      ...month,
      id: newId('bm'),
      baseline_id: next.id,
      pv_amount: change ? change.pvAmount : month.pv_amount,
    };
  });
  const statements: DbStatement[] = [
    {
      sql: 'UPDATE baseline_versions SET is_active = 0 WHERE project_id = ?',
      params: [project.id],
    },
    {
      sql: `INSERT INTO baseline_versions (id, project_id, version_no, label, is_active, created_at, approved_by)
            VALUES (?, ?, ?, ?, ?, ?, ?)`,
      params: [
        next.id,
        next.project_id,
        next.version_no,
        next.label,
        next.is_active,
        next.created_at,
        next.approved_by,
      ],
    },
    ...adjusted.map((month) => ({
      sql: `INSERT INTO baseline_months (id, baseline_id, month_index, pv_amount)
            VALUES (?, ?, ?, ?)`,
      params: [month.id, month.baseline_id, month.month_index, month.pv_amount],
    })),
  ];
  await db.batch(statements);
  return next;
}
