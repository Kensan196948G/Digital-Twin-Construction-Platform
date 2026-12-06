import { describe, expect, it } from 'vitest';
import {
  computeProgressPct,
  computePv,
  evaluate,
  pickRule,
  timeProgress,
  type EvaluationContext,
} from '../../src/server/domain/evm';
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
} from '../../src/server/store/types';

const THRESHOLDS: ThresholdRow = {
  project_id: 'p1',
  warn_x1000: 950,
  action_x1000: 900,
  eac_overrun_x1000: 50,
  warn_days: 14,
};

function project(overrides: Partial<ProjectRow> = {}): ProjectRow {
  return {
    id: 'p1',
    code: 'P1',
    name: 'テスト現場',
    bac: 1_000,
    planned_months: 10,
    start_date: '2026-01-01',
    as_of_date: '2026-06-30',
    status: 'active',
    created_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function baseline(): BaselineVersionRow {
  return {
    id: 'bl1',
    project_id: 'p1',
    version_no: 1,
    label: 'v1',
    is_active: 1,
    created_at: '2026-01-01T00:00:00.000Z',
    approved_by: 'owner',
  };
}

function months(count = 10, amount = 100): BaselineMonthRow[] {
  return Array.from({ length: count }, (_, index) => ({
    id: `bm${index + 1}`,
    baseline_id: 'bl1',
    month_index: index + 1,
    pv_amount: amount,
  }));
}

function element(overrides: Partial<BimElementRow> = {}): BimElementRow {
  return {
    id: 'e1',
    project_id: 'p1',
    ifc_guid: 'GUID-1',
    name: '1F柱',
    floor: '1F',
    work_type: '鉄筋',
    quantity: 100,
    unit: '本',
    planned_month: 1,
    ...overrides,
  };
}

function budget(overrides: Partial<BudgetItemRow> = {}): BudgetItemRow {
  return {
    id: 'b1',
    project_id: 'p1',
    code: 'B1',
    name: '鉄筋工事',
    work_type: '鉄筋',
    account: '01',
    amount: 1_000,
    is_non_element: 0,
    ...overrides,
  };
}

function link(overrides: Partial<ElementBudgetLinkRow> = {}): ElementBudgetLinkRow {
  return {
    id: 'l1',
    element_id: 'e1',
    budget_item_id: 'b1',
    allocation_pct: 100,
    ...overrides,
  };
}

function rule(overrides: Partial<EvRuleRow> = {}): EvRuleRow {
  return {
    id: 'r1',
    project_id: 'p1',
    work_type: '鉄筋',
    rule_type: 'quantity',
    rule_version: 1,
    effective_from: '2026-01-01',
    ...overrides,
  };
}

function event(overrides: Partial<ProgressEventRow> = {}): ProgressEventRow {
  return {
    id: 'ev1',
    project_id: 'p1',
    element_id: 'e1',
    event_type: 'quantity',
    quantity: 60,
    occurred_on: '2026-06-20',
    status: 'approved',
    note: '',
    evidence_ref: '',
    submitted_by: 'site-staff',
    approved_by: 'owner',
    created_at: '2026-06-20T00:00:00.000Z',
    ...overrides,
  };
}

function cost(overrides: Partial<CostRecordRow> = {}): CostRecordRow {
  return {
    id: 'c1',
    project_id: 'p1',
    kind: 'actual',
    work_type: '鉄筋',
    amount: 600,
    period: '2026-06',
    note: '',
    created_at: '2026-06-30T00:00:00.000Z',
    ...overrides,
  };
}

function context(overrides: Partial<EvaluationContext> = {}): EvaluationContext {
  return {
    project: project(),
    baseline: baseline(),
    baselineMonths: months(),
    budgetItems: [budget()],
    elements: [element()],
    links: [link()],
    rules: [rule()],
    events: [event()],
    costs: [cost()],
    thresholds: THRESHOLDS,
    history: [],
    asOf: '2026-06-30',
    ...overrides,
  };
}

function snapshot(date: string, cpi: number, spi: number): MetricSnapshotRow {
  return {
    id: `s-${date}`,
    project_id: 'p1',
    snapshot_date: date,
    baseline_version_id: 'bl1',
    pv: 100,
    ev: 100,
    ac: 100,
    cpi_x1000: Math.round(cpi * 1000),
    spi_x1000: Math.round(spi * 1000),
    eac_opt: 100,
    eac_exp: 100,
    eac_pess: 100,
    vac_exp: 0,
    tcpi_x1000: 1000,
    judgment: 'watch',
    below_warn_days: 1,
    data_quality: 0,
    created_at: `${date}T00:00:00.000Z`,
  };
}

describe('date / PV', () => {
  it('月内は日割りし、月末で満額になる', () => {
    const pvMid = computePv(months(2, 100), '2026-01-01', '2026-01-16');
    expect(pvMid).toBe(52); // 16/31日
    const pvEnd = computePv(months(2, 100), '2026-01-01', '2026-01-31');
    expect(pvEnd).toBe(100);
    const pvTwo = computePv(months(2, 100), '2026-01-01', '2026-02-28');
    expect(pvTwo).toBe(200);
  });

  it('開始前はPV 0', () => {
    expect(computePv(months(), '2026-01-01', '2025-12-31')).toBe(0);
  });

  it('非部材予算の時間按分率は0〜1に収まる', () => {
    expect(timeProgress('2026-01-01', 10, '2025-12-01')).toBe(0);
    expect(timeProgress('2026-01-01', 10, '2026-12-01')).toBe(1);
    expect(timeProgress('2026-01-01', 10, '2026-06-01')).toBeGreaterThan(0.4);
  });
});

describe('EV計上ルール', () => {
  it('0/100 は完了時のみ100%', () => {
    expect(computeProgressPct(element(), [], '0_100')).toBe(0);
    expect(computeProgressPct(element(), [event({ event_type: 'start' })], '0_100')).toBe(0);
    expect(computeProgressPct(element(), [event({ event_type: 'complete' })], '0_100')).toBe(100);
  });

  it('50/50 は着手50%・完了100%', () => {
    expect(computeProgressPct(element(), [event({ event_type: 'start' })], '50_50')).toBe(50);
    expect(computeProgressPct(element(), [event({ event_type: 'complete' })], '50_50')).toBe(100);
  });

  it('数量比率は累計数量で進捗し、100%で上限', () => {
    expect(
      computeProgressPct(
        element({ quantity: 100 }),
        [event({ quantity: 30 }), event({ id: 'ev2', quantity: 40 })],
        'quantity',
      ),
    ).toBe(70);
    expect(
      computeProgressPct(
        element({ quantity: 100 }),
        [event({ quantity: 80 }), event({ id: 'ev2', quantity: 50 })],
        'quantity',
      ),
    ).toBe(100);
  });

  it('ルールは有効日の新しい版を採用する', () => {
    const rules = [
      rule({ rule_type: '0_100', rule_version: 1 }),
      rule({ id: 'r2', rule_type: '50_50', rule_version: 2, effective_from: '2026-05-01' }),
    ];
    expect(pickRule(rules, '鉄筋', '2026-04-01')).toBe('0_100');
    expect(pickRule(rules, '鉄筋', '2026-06-01')).toBe('50_50');
    expect(pickRule([], '鉄骨', '2026-06-01')).toBe('0_100');
  });
});

describe('EVM指標', () => {
  it('PV・EV・CV・SV・CPI・SPIを計算する', () => {
    const result = evaluate(context());
    expect(result.metrics.pv).toBe(600);
    expect(result.metrics.ev).toBe(600);
    expect(result.metrics.ac).toBe(600);
    expect(result.metrics.cv).toBe(0);
    expect(result.metrics.sv).toBe(0);
    expect(result.metrics.cpi).toBe(1);
    expect(result.metrics.spi).toBe(1);
    expect(result.metrics.eacExp).toBe(1_000);
    expect(result.metrics.vacExp).toBe(0);
    expect(result.metrics.tcpi).toBe(1);
    expect(result.judgment.level).toBe('normal');
  });

  it('EAC 3シナリオとTCPIを構想書の式で計算する', () => {
    const result = evaluate(context({ costs: [cost({ amount: 700 })] }));
    expect(result.metrics.ac).toBe(700);
    expect(result.metrics.cpi).toBeCloseTo(600 / 700, 6);
    expect(result.metrics.eacOpt).toBe(700 + 400);
    expect(result.metrics.eacExp).toBe(Math.round(1_000 / (600 / 700)));
    expect(result.metrics.eacPess).toBe(700 + Math.round(400 / ((600 / 700) * (600 / 600))));
    expect(result.metrics.vacExp).toBe(1_000 - result.metrics.eacExp);
    expect(result.metrics.tcpi).toBeCloseTo(400 / 300, 6);
  });

  it('コミット原価は出来高相当分だけACに加算する', () => {
    const result = evaluate(
      context({
        costs: [cost({ amount: 600 }), cost({ id: 'c2', kind: 'commit', amount: 100 })],
      }),
    );
    // EV比率 600/1000 = 0.6 → 60 を加算
    expect(result.metrics.ac).toBe(660);
    expect(result.costBreakdown.commitAdjusted).toBe(60);
  });

  it('承認済みイベントだけをEVに反映する', () => {
    const result = evaluate(
      context({
        events: [event({ quantity: 60 }), event({ id: 'ev2', quantity: 40, status: 'pending' })],
      }),
    );
    expect(result.metrics.ev).toBe(600);
    expect(result.counts.pendingEvents).toBe(1);
  });

  it('非部材予算は時間按分でEV計上する', () => {
    const result = evaluate(
      context({
        budgetItems: [
          budget({ amount: 1_000 }),
          budget({ id: 'b2', amount: 1_000, is_non_element: 1 }),
        ],
        links: [link({ allocation_pct: 100 })],
      }),
    );
    // 部材 1,000 × 60% + 非部材 1,000 × 時間按分
    const expectedNonElement = Math.round(1_000 * timeProgress('2026-01-01', 10, '2026-06-30'));
    expect(result.metrics.ev).toBe(600 + expectedNonElement);
  });

  it('予算の按分率合計が100%でない場合に検出する', () => {
    const result = evaluate(context({ links: [link({ allocation_pct: 60 })] }));
    expect(result.linkIntegrity.brokenLinks.length).toBeGreaterThan(0);
    expect(result.linkIntegrity.linkRatePct).toBe(60);
  });
});

describe('判定ルール', () => {
  it('0.95未満が14日未満なら計画どおり（暫定）', () => {
    const result = evaluate(
      context({
        events: [event({ quantity: 56 })],
        costs: [cost({ amount: 560 })],
        history: [snapshot('2026-06-28', 1, 0.933)],
      }),
    );
    expect(result.metrics.spi).toBeCloseTo(560 / 600, 6);
    expect(result.metrics.cpi).toBe(1);
    expect(result.judgment.level).toBe('normal');
    expect(result.judgment.belowWarnDays).toBeGreaterThanOrEqual(1);
  });

  it('0.95未満が14日以上継続すると要注意', () => {
    const result = evaluate(
      context({
        events: [event({ quantity: 56 })],
        costs: [cost({ amount: 560 })],
        history: [snapshot('2026-06-10', 1, 0.933), snapshot('2026-06-20', 1, 0.933)],
      }),
    );
    expect(result.judgment.level).toBe('watch');
    expect(result.judgment.belowWarnDays).toBeGreaterThanOrEqual(14);
  });

  it('0.90未満は要対策', () => {
    const result = evaluate(context({ costs: [cost({ amount: 700 })] }));
    expect(result.judgment.level).toBe('action');
  });

  it('標準EACがBACの5%超でも要対策', () => {
    // CPI 0.95 → EAC = 1052.6 > 1050
    const result = evaluate(
      context({
        costs: [cost({ amount: 632 })],
        history: [snapshot('2026-06-10', 0.95, 1), snapshot('2026-06-20', 0.95, 1)],
      }),
    );
    expect(result.metrics.cpi).toBeGreaterThan(0.9);
    expect(result.metrics.eacExp).toBeGreaterThan(1_050);
    expect(result.judgment.level).toBe('action');
  });
});
