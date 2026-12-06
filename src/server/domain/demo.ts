// デモ用の架空データ（構想書 03章のシナリオを再現する）。
// 実データではないことを UI と README に明記する。
import type {
  AppRole,
  AppUserRow,
  BaselineMonthRow,
  BaselineVersionRow,
  BimElementRow,
  BudgetItemRow,
  CostRecordRow,
  Db,
  DbStatement,
  ElementBudgetLinkRow,
  EvRuleRow,
  MetricSnapshotRow,
  ProgressEventRow,
  ProjectRow,
  ThresholdRow,
} from '../store/types';
import { evaluate, toSnapshotRow, type EvaluationContext } from './evm';
import { weeklyDates } from './dashboard';
import { upsertSnapshot, insertAudit } from '../repo';

export const DEMO_PROJECT_ID = 'proj-demo-5d';
export const DEMO_PROJECT_CODE = 'DEMO-5D-001';
const BAC = 1_000_000_000;
const AS_OF = '2026-09-30';

export interface DemoUser {
  email: string;
  role: AppRole;
  displayName: string;
}

export const DEFAULT_DEMO_USERS: DemoUser[] = [
  { email: 'admin@example.com', role: 'admin', displayName: '管理者（デモ）' },
  { email: 'user@example.com', role: 'user', displayName: '利用者（デモ）' },
];

interface DemoRows {
  project: ProjectRow;
  appUsers: AppUserRow[];
  baseline: BaselineVersionRow;
  baselineMonths: BaselineMonthRow[];
  budgetItems: BudgetItemRow[];
  elements: BimElementRow[];
  links: ElementBudgetLinkRow[];
  rules: EvRuleRow[];
  events: ProgressEventRow[];
  costs: CostRecordRow[];
  thresholds: ThresholdRow;
}

const MONTHS = [60, 90, 120, 140, 160, 180, 60, 50, 40, 40, 35, 25].map((v) => v * 1_000_000);

function timestamp(date: string): string {
  return `${date}T00:00:00.000Z`;
}

function buildWorkTypeElements(input: {
  projectId: string;
  workType: string;
  budgetItemId: string;
  names: string[];
  floors: string[];
  allocations: number[];
  quantity: number;
  unit: string;
  plannedMonth: number;
  indexStart: number;
}): { elements: BimElementRow[]; links: ElementBudgetLinkRow[] } {
  const elements: BimElementRow[] = [];
  const links: ElementBudgetLinkRow[] = [];
  input.names.forEach((name, index) => {
    const suffix = String(input.indexStart + index).padStart(2, '0');
    const id = `el-demo-${input.workType}-${suffix}`;
    elements.push({
      id,
      project_id: input.projectId,
      ifc_guid: `GUID-${input.workType.toUpperCase()}-${suffix}-0001`,
      name,
      floor: input.floors[index] ?? '1F',
      work_type: input.workType,
      quantity: input.quantity,
      unit: input.unit,
      planned_month: input.plannedMonth,
    });
    links.push({
      id: `link-demo-${input.workType}-${suffix}`,
      element_id: id,
      budget_item_id: input.budgetItemId,
      allocation_pct: input.allocations[index] ?? 0,
    });
  });
  return { elements, links };
}

export function buildDemoRows(users: DemoUser[] = DEFAULT_DEMO_USERS): DemoRows {
  const project: ProjectRow = {
    id: DEMO_PROJECT_ID,
    code: DEMO_PROJECT_CODE,
    name: 'みらい建設 パイロットビル新築工事（架空データ）',
    bac: BAC,
    planned_months: 12,
    start_date: '2026-04-01',
    as_of_date: AS_OF,
    status: 'active',
    created_at: timestamp('2026-04-01'),
  };

  const baseline: BaselineVersionRow = {
    id: 'bl-demo-v1',
    project_id: DEMO_PROJECT_ID,
    version_no: 1,
    label: '初期ベースライン v1',
    is_active: 1,
    created_at: timestamp('2026-04-01'),
    approved_by: 'owner',
  };

  const baselineMonths: BaselineMonthRow[] = MONTHS.map((amount, index) => ({
    id: `bm-demo-${String(index + 1).padStart(2, '0')}`,
    baseline_id: baseline.id,
    month_index: index + 1,
    pv_amount: amount,
  }));

  const budgetItems: BudgetItemRow[] = [
    ['bud-01', '鉄筋工事', '鉄筋', '01-01', 200_000_000, 0],
    ['bud-02', '型枠工事', '型枠', '01-02', 150_000_000, 0],
    ['bud-03', 'コンクリート工事', 'コンクリート', '01-03', 250_000_000, 0],
    ['bud-04', '鉄骨工事', '鉄骨', '01-04', 150_000_000, 0],
    ['bud-05', '設備工事', '設備', '02-01', 100_000_000, 0],
    ['bud-06', '仕上げ工事', '仕上げ', '03-01', 50_000_000, 0],
    ['bud-07', '仮設工事', '仮設', '04-01', 60_000_000, 1],
    ['bud-08', '共通費・経費', '共通', '05-01', 40_000_000, 1],
  ].map(([id, name, workType, account, amount, nonElement]) => ({
    id: id as string,
    project_id: DEMO_PROJECT_ID,
    code: id as string,
    name: name as string,
    work_type: workType as string,
    account: account as string,
    amount: amount as number,
    is_non_element: nonElement as number,
  }));

  const groups = [
    buildWorkTypeElements({
      projectId: DEMO_PROJECT_ID,
      workType: '鉄筋',
      budgetItemId: 'bud-01',
      names: ['1F柱主筋（C1）', '1F柱主筋（C2）', '2F梁主筋（G1）', '2F梁主筋（G2）'],
      floors: ['1F', '1F', '2F', '2F'],
      allocations: [25, 25, 25, 25],
      quantity: 100,
      unit: '箇所',
      plannedMonth: 2,
      indexStart: 1,
    }),
    buildWorkTypeElements({
      projectId: DEMO_PROJECT_ID,
      workType: '型枠',
      budgetItemId: 'bud-02',
      names: ['1F柱型枠（C1）', '1F柱型枠（C2）', '2F梁型枠（G1）', '2F梁型枠（G2）'],
      floors: ['1F', '1F', '2F', '2F'],
      allocations: [25, 25, 25, 25],
      quantity: 100,
      unit: '箇所',
      plannedMonth: 2,
      indexStart: 1,
    }),
    buildWorkTypeElements({
      projectId: DEMO_PROJECT_ID,
      workType: 'コンクリート',
      budgetItemId: 'bud-03',
      names: [
        '1F柱打設（C1）',
        '1F柱打設（C2）',
        '2F梁打設（G1）',
        '2F梁打設（G2）',
        '3Fスラブ打設',
      ],
      floors: ['1F', '1F', '2F', '2F', '3F'],
      allocations: [20, 20, 20, 20, 20],
      quantity: 100,
      unit: 'm3',
      plannedMonth: 3,
      indexStart: 1,
    }),
    buildWorkTypeElements({
      projectId: DEMO_PROJECT_ID,
      workType: '鉄骨',
      budgetItemId: 'bud-04',
      names: ['1F鉄骨建方（S1）', '2F鉄骨建方（S2）', '3F鉄骨建方（S3）'],
      floors: ['1F', '2F', '3F'],
      allocations: [34, 33, 33],
      quantity: 100,
      unit: '本',
      plannedMonth: 4,
      indexStart: 1,
    }),
    buildWorkTypeElements({
      projectId: DEMO_PROJECT_ID,
      workType: '設備',
      budgetItemId: 'bud-05',
      names: ['1F空調ダクト', '1F給排水配管', '2F空調ダクト', '2F電気配線'],
      floors: ['1F', '1F', '2F', '2F'],
      allocations: [25, 25, 25, 25],
      quantity: 100,
      unit: '式',
      plannedMonth: 5,
      indexStart: 1,
    }),
    buildWorkTypeElements({
      projectId: DEMO_PROJECT_ID,
      workType: '仕上げ',
      budgetItemId: 'bud-06',
      names: ['1F内装仕上げ', '2F内装仕上げ'],
      floors: ['1F', '2F'],
      allocations: [50, 50],
      quantity: 100,
      unit: '式',
      plannedMonth: 6,
      indexStart: 1,
    }),
  ];

  const elements = groups.flatMap((g) => g.elements);
  const links = groups.flatMap((g) => g.links);

  const rules: EvRuleRow[] = [
    ['鉄筋', '50_50'],
    ['型枠', '50_50'],
    ['コンクリート', '0_100'],
    ['鉄骨', 'quantity'],
    ['設備', '0_100'],
    ['仕上げ', '0_100'],
    ['仮設', '0_100'],
    ['共通', '0_100'],
  ].map(([workType, ruleType], index) => ({
    id: `rule-demo-${String(index + 1).padStart(2, '0')}`,
    project_id: DEMO_PROJECT_ID,
    work_type: workType as string,
    rule_type: ruleType as EvRuleRow['rule_type'],
    rule_version: 1,
    effective_from: '2026-04-01',
  }));

  const approvedEvents: Array<
    [string, string, ProgressEventRow['event_type'], number | null, string, string]
  > = [
    ['ev-demo-01', 'el-demo-鉄筋-01', 'complete', null, '2026-05-08', '1F柱主筋の検査完了'],
    ['ev-demo-02', 'el-demo-型枠-01', 'start', null, '2026-05-22', '1F柱型枠に着手'],
    ['ev-demo-03', 'el-demo-鉄筋-02', 'complete', null, '2026-06-05', '1F柱主筋（C2）検査完了'],
    ['ev-demo-04', 'el-demo-コンクリート-01', 'complete', null, '2026-06-12', '1F柱打設完了'],
    ['ev-demo-05', 'el-demo-型枠-02', 'complete', null, '2026-06-19', '1F柱型枠（C2）完了'],
    ['ev-demo-06', 'el-demo-鉄筋-03', 'start', null, '2026-07-03', '2F梁主筋に着手'],
    ['ev-demo-07', 'el-demo-コンクリート-02', 'complete', null, '2026-07-10', '1F柱打設（C2）完了'],
    ['ev-demo-08', 'el-demo-鉄骨-01', 'quantity', 50, '2026-07-17', '1F鉄骨建方 50/100本'],
    ['ev-demo-09', 'el-demo-コンクリート-03', 'complete', null, '2026-07-31', '2F梁打設（G1）完了'],
    ['ev-demo-10', 'el-demo-鉄骨-01', 'quantity', 30, '2026-08-07', '1F鉄骨建方 80/100本'],
    ['ev-demo-11', 'el-demo-鉄骨-02', 'quantity', 40, '2026-08-14', '2F鉄骨建方 40/100本'],
    ['ev-demo-12', 'el-demo-設備-01', 'complete', null, '2026-08-21', '1F空調ダクト完了'],
    ['ev-demo-13', 'el-demo-型枠-03', 'complete', null, '2026-08-28', '2F梁型枠（G1）完了'],
    ['ev-demo-14', 'el-demo-鉄骨-02', 'quantity', 20, '2026-09-04', '2F鉄骨建方 60/100本'],
    ['ev-demo-15', 'el-demo-鉄骨-03', 'quantity', 20, '2026-09-11', '3F鉄骨建方 20/100本'],
    ['ev-demo-16', 'el-demo-設備-02', 'complete', null, '2026-09-18', '1F給排水配管完了'],
    ['ev-demo-17', 'el-demo-設備-03', 'complete', null, '2026-09-22', '2F空調ダクト完了'],
    ['ev-demo-18', 'el-demo-仕上げ-01', 'complete', null, '2026-09-25', '1F内装仕上げ完了'],
  ];

  const events: ProgressEventRow[] = approvedEvents.map(
    ([id, elementId, eventType, quantity, occurredOn, note]) => ({
      id,
      project_id: DEMO_PROJECT_ID,
      element_id: elementId,
      event_type: eventType,
      quantity,
      occurred_on: occurredOn,
      status: 'approved',
      note,
      evidence_ref: `demo://evidence/${id}`,
      submitted_by: 'site-staff',
      approved_by: 'site-manager',
      created_at: timestamp(occurredOn),
    }),
  );

  // 承認待ち（縦断スライスの操作対象）
  events.push(
    {
      id: 'ev-demo-19',
      project_id: DEMO_PROJECT_ID,
      element_id: 'el-demo-コンクリート-04',
      event_type: 'complete',
      quantity: null,
      occurred_on: '2026-09-29',
      status: 'pending',
      note: '2F梁打設（G2）完了・検査待ち',
      evidence_ref: 'demo://evidence/ev-demo-19',
      submitted_by: 'site-staff',
      approved_by: null,
      created_at: timestamp('2026-09-29'),
    },
    {
      id: 'ev-demo-20',
      project_id: DEMO_PROJECT_ID,
      element_id: 'el-demo-仕上げ-02',
      event_type: 'complete',
      quantity: null,
      occurred_on: '2026-09-30',
      status: 'pending',
      note: '2F内装仕上げ完了・承認待ち',
      evidence_ref: 'demo://evidence/ev-demo-20',
      submitted_by: 'site-staff',
      approved_by: null,
      created_at: timestamp('2026-09-30'),
    },
  );

  // 原価: 実績（月次）＋労務推定＋コミット原価
  const actualMatrix: Array<Record<string, number>> = [
    { 鉄筋: 15, 型枠: 10, コンクリート: 10, 鉄骨: 5, 設備: 5, 仕上げ: 0, 仮設: 5, 共通: 0 },
    { 鉄筋: 20, 型枠: 12, コンクリート: 15, 鉄骨: 5, 設備: 5, 仕上げ: 0, 仮設: 5, 共通: 3 },
    { 鉄筋: 20, 型枠: 15, コンクリート: 20, 鉄骨: 8, 設備: 7, 仕上げ: 0, 仮設: 6, 共通: 4 },
    { 鉄筋: 25, 型枠: 18, コンクリート: 25, 鉄骨: 10, 設備: 9, 仕上げ: 0, 仮設: 5, 共通: 3 },
    { 鉄筋: 25, 型枠: 20, コンクリート: 30, 鉄骨: 12, 設備: 10, 仕上げ: 5, 仮設: 5, 共通: 3 },
    { 鉄筋: 20, 型枠: 15, コンクリート: 45, 鉄骨: 40, 設備: 10, 仕上げ: 5, 仮設: 3, 共通: 2 },
  ];
  const costs: CostRecordRow[] = [];
  actualMatrix.forEach((matrix, monthIndex) => {
    const period = `2026-${String(monthIndex + 4).padStart(2, '0')}`;
    Object.entries(matrix).forEach(([workType, amountInMillions]) => {
      costs.push({
        id: `cost-demo-actual-${period}-${workType}`,
        project_id: DEMO_PROJECT_ID,
        kind: 'actual',
        work_type: workType,
        amount: amountInMillions * 1_000_000,
        period,
        note: 'デモ実績原価',
        created_at: timestamp(`${period}-28`),
      });
    });
    costs.push({
      id: `cost-demo-labor-${period}`,
      project_id: DEMO_PROJECT_ID,
      kind: 'labor',
      work_type: '共通',
      amount: 10_000_000,
      period,
      note: '労務日報からの推定（工種・協力会社単位）',
      created_at: timestamp(`${period}-28`),
    });
  });

  const commits: Array<[string, number, string]> = [
    ['鉄筋', 30_000_000, '2026-05'],
    ['型枠', 20_000_000, '2026-06'],
    ['コンクリート', 30_000_000, '2026-06'],
    ['鉄骨', 10_000_000, '2026-07'],
    ['設備', 10_000_000, '2026-07'],
  ];
  commits.forEach(([workType, amount, period], index) => {
    costs.push({
      id: `cost-demo-commit-${String(index + 1).padStart(2, '0')}`,
      project_id: DEMO_PROJECT_ID,
      kind: 'commit',
      work_type: workType,
      amount,
      period,
      note: '発注確定額（出来高相当分のみACに加算）',
      created_at: timestamp(`${period}-15`),
    });
  });

  const thresholds: ThresholdRow = {
    project_id: DEMO_PROJECT_ID,
    warn_x1000: 950,
    action_x1000: 900,
    eac_overrun_x1000: 50,
    warn_days: 14,
  };

  const appUsers: AppUserRow[] = users.map((user) => ({
    email: user.email.trim().toLowerCase(),
    role: user.role,
    display_name: user.displayName,
    is_active: 1,
    created_at: timestamp('2026-04-01'),
  }));

  return {
    project,
    appUsers,
    baseline,
    baselineMonths,
    budgetItems,
    elements,
    links,
    rules,
    events,
    costs,
    thresholds,
  };
}

async function tableHasRows(db: Db, projectId: string): Promise<boolean> {
  const rows = await db.all<{ id: string }>('SELECT id FROM projects WHERE id = ? LIMIT 1', [
    projectId,
  ]);
  return rows.length > 0;
}

async function resetDemo(db: Db): Promise<void> {
  await db.batch([
    {
      sql: 'DELETE FROM audit_log WHERE project_id = ?',
      params: [DEMO_PROJECT_ID],
    },
    {
      sql: 'DELETE FROM corrective_actions WHERE project_id = ?',
      params: [DEMO_PROJECT_ID],
    },
    {
      sql: 'DELETE FROM metric_snapshots WHERE project_id = ?',
      params: [DEMO_PROJECT_ID],
    },
    {
      sql: 'DELETE FROM cost_records WHERE project_id = ?',
      params: [DEMO_PROJECT_ID],
    },
    {
      sql: 'DELETE FROM progress_events WHERE project_id = ?',
      params: [DEMO_PROJECT_ID],
    },
    {
      sql: `DELETE FROM element_budget_links WHERE element_id IN
            (SELECT id FROM bim_elements WHERE project_id = ?)`,
      params: [DEMO_PROJECT_ID],
    },
    { sql: 'DELETE FROM ev_rules WHERE project_id = ?', params: [DEMO_PROJECT_ID] },
    { sql: 'DELETE FROM bim_elements WHERE project_id = ?', params: [DEMO_PROJECT_ID] },
    { sql: 'DELETE FROM budget_items WHERE project_id = ?', params: [DEMO_PROJECT_ID] },
    {
      sql: `DELETE FROM baseline_months WHERE baseline_id IN
            (SELECT id FROM baseline_versions WHERE project_id = ?)`,
      params: [DEMO_PROJECT_ID],
    },
    { sql: 'DELETE FROM baseline_versions WHERE project_id = ?', params: [DEMO_PROJECT_ID] },
    { sql: 'DELETE FROM project_thresholds WHERE project_id = ?', params: [DEMO_PROJECT_ID] },
    { sql: 'DELETE FROM projects WHERE id = ?', params: [DEMO_PROJECT_ID] },
  ]);
}

function appUserStatements(users: DemoUser[]): DbStatement[] {
  return users.map((user) => ({
    sql: `INSERT INTO app_users (email, role, display_name, is_active, created_at)
          VALUES (?, ?, ?, ?, ?)
          ON CONFLICT (email) DO UPDATE SET
            role = excluded.role,
            display_name = excluded.display_name,
            is_active = excluded.is_active`,
    params: [
      user.email.trim().toLowerCase(),
      user.role,
      user.displayName,
      1,
      timestamp('2026-04-01'),
    ],
  }));
}

/**
 * デモデータを投入する。既に存在する場合はプロジェクトを作らず、
 * app_users（Accessで許可する2名）だけを upsert する。
 * reset=true の場合はデモプロジェクトの行だけを削除して再作成する（デモDB専用）。
 */
export async function seedDemo(
  db: Db,
  options: { reset?: boolean; users?: DemoUser[] } = {},
): Promise<{ seeded: boolean; projectId: string; snapshots: number }> {
  const selectedUsers = options.users ?? DEFAULT_DEMO_USERS;
  const userStatements = appUserStatements(selectedUsers);
  if (await tableHasRows(db, DEMO_PROJECT_ID)) {
    await db.batch(userStatements);
    if (!options.reset) {
      return { seeded: false, projectId: DEMO_PROJECT_ID, snapshots: 0 };
    }
    await resetDemo(db);
  }

  const rows = buildDemoRows(selectedUsers);
  const statements = [
    {
      sql: `INSERT INTO projects (id, code, name, bac, planned_months, start_date, as_of_date, status, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        rows.project.id,
        rows.project.code,
        rows.project.name,
        rows.project.bac,
        rows.project.planned_months,
        rows.project.start_date,
        rows.project.as_of_date,
        rows.project.status,
        rows.project.created_at,
      ],
    },
    {
      sql: `INSERT INTO project_thresholds (project_id, warn_x1000, action_x1000, eac_overrun_x1000, warn_days)
            VALUES (?, ?, ?, ?, ?)`,
      params: [
        rows.thresholds.project_id,
        rows.thresholds.warn_x1000,
        rows.thresholds.action_x1000,
        rows.thresholds.eac_overrun_x1000,
        rows.thresholds.warn_days,
      ],
    },
    ...userStatements,
    {
      sql: `INSERT INTO baseline_versions (id, project_id, version_no, label, is_active, created_at, approved_by)
            VALUES (?, ?, ?, ?, ?, ?, ?)`,
      params: [
        rows.baseline.id,
        rows.baseline.project_id,
        rows.baseline.version_no,
        rows.baseline.label,
        rows.baseline.is_active,
        rows.baseline.created_at,
        rows.baseline.approved_by,
      ],
    },
    ...rows.baselineMonths.map((month) => ({
      sql: `INSERT INTO baseline_months (id, baseline_id, month_index, pv_amount) VALUES (?, ?, ?, ?)`,
      params: [month.id, month.baseline_id, month.month_index, month.pv_amount],
    })),
    ...rows.budgetItems.map((item) => ({
      sql: `INSERT INTO budget_items (id, project_id, code, name, work_type, account, amount, is_non_element)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        item.id,
        item.project_id,
        item.code,
        item.name,
        item.work_type,
        item.account,
        item.amount,
        item.is_non_element,
      ],
    })),
    ...rows.elements.map((element) => ({
      sql: `INSERT INTO bim_elements (id, project_id, ifc_guid, name, floor, work_type, quantity, unit, planned_month)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        element.id,
        element.project_id,
        element.ifc_guid,
        element.name,
        element.floor,
        element.work_type,
        element.quantity,
        element.unit,
        element.planned_month,
      ],
    })),
    ...rows.links.map((link) => ({
      sql: `INSERT INTO element_budget_links (id, element_id, budget_item_id, allocation_pct)
            VALUES (?, ?, ?, ?)`,
      params: [link.id, link.element_id, link.budget_item_id, link.allocation_pct],
    })),
    ...rows.rules.map((rule) => ({
      sql: `INSERT INTO ev_rules (id, project_id, work_type, rule_type, rule_version, effective_from)
            VALUES (?, ?, ?, ?, ?, ?)`,
      params: [
        rule.id,
        rule.project_id,
        rule.work_type,
        rule.rule_type,
        rule.rule_version,
        rule.effective_from,
      ],
    })),
    ...rows.events.map((event) => ({
      sql: `INSERT INTO progress_events
            (id, project_id, element_id, event_type, quantity, occurred_on, status, note, evidence_ref, submitted_by, approved_by, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        event.id,
        event.project_id,
        event.element_id,
        event.event_type,
        event.quantity,
        event.occurred_on,
        event.status,
        event.note,
        event.evidence_ref,
        event.submitted_by,
        event.approved_by,
        event.created_at,
      ],
    })),
    ...rows.costs.map((cost) => ({
      sql: `INSERT INTO cost_records (id, project_id, kind, work_type, amount, period, note, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        cost.id,
        cost.project_id,
        cost.kind,
        cost.work_type,
        cost.amount,
        cost.period,
        cost.note,
        cost.created_at,
      ],
    })),
  ];
  await db.batch(statements);

  // 週次スナップショット（同じ計算エンジンで生成し、履歴と現在値を一致させる）
  const history: MetricSnapshotRow[] = [];
  const dates = [...weeklyDates('2026-07-31', '2026-09-25'), AS_OF];
  for (const date of dates) {
    const context: EvaluationContext = {
      project: rows.project,
      baseline: rows.baseline,
      baselineMonths: rows.baselineMonths,
      budgetItems: rows.budgetItems,
      elements: rows.elements,
      links: rows.links,
      rules: rows.rules,
      events: rows.events,
      costs: rows.costs,
      thresholds: rows.thresholds,
      history,
      asOf: date,
    };
    const result = evaluate(context);
    const snapshot: MetricSnapshotRow = {
      id: `snap-demo-${date.replaceAll('-', '')}`,
      ...toSnapshotRow(rows.project.id, rows.baseline.id, date, result, `${date}T23:59:00.000Z`),
    };
    await upsertSnapshot(db, snapshot);
    history.push(snapshot);
  }

  await insertAudit(db, {
    projectId: rows.project.id,
    entity: 'project',
    entityId: rows.project.id,
    action: 'seed',
    actor: 'system',
    detail: 'デモデータを投入（架空データ）',
  });

  return { seeded: true, projectId: rows.project.id, snapshots: dates.length };
}
