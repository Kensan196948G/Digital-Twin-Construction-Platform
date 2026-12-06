import { useEffect, useMemo, useState } from 'react';
import type { DashboardDto } from '../../shared/types';
import { api } from '../api';
import { messageOf, useApiData, useToast } from '../hooks';
import type { ProjectLite } from '../components/AppShell';
import { ErrorPanel, PageHeader, SkeletonPanel, Spinner, Toast } from '../components/States';
import { ActionList } from '../components/DashboardParts';
import { Tabs, type TabItem } from '../components/Tabs';
import { formatOku, formatSignedOku, judgmentTone } from '../format';
import { Icon } from '../components/Icon';

type ActionTab = 'action' | 'cost' | 'history';

const ACTION_TABS: TabItem[] = [
  { id: 'action', label: '対策・再ベースライン', icon: 'wrench' },
  { id: 'cost', label: '原価の追加入力', icon: 'plus' },
  { id: 'history', label: '対策の履歴', icon: 'list' },
];

interface ActionsData {
  dashboard: DashboardDto;
  baseline: {
    baseline: { id: string; versionNo: number; label: string };
    months: Array<{ monthIndex: number; pvAmount: number }>;
  };
}

type MonthRow = { monthIndex: number; pvAmount: number };

export function ActionsPage({ project }: { project: ProjectLite }) {
  const { data, loading, error, refresh, setData } = useApiData<ActionsData>(async () => {
    const [dashboard, baseline] = await Promise.all([
      api.dashboard(project.id),
      api.baselineMonths(project.id),
    ]);
    return { dashboard, baseline };
  }, [project.id]);
  const toast = useToast();
  const [tab, setTab] = useState<ActionTab>('action');

  const [cause, setCause] = useState('');
  const [action, setAction] = useState('');
  const [owner, setOwner] = useState('現場所長');
  const [dueDate, setDueDate] = useState('');
  const [decision, setDecision] = useState('');
  const [actionBusy, setActionBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const [months, setMonths] = useState<MonthRow[]>([]);
  const [baselineLabel, setBaselineLabel] = useState('');
  const [baselineBusy, setBaselineBusy] = useState(false);
  const [baselineError, setBaselineError] = useState<string | null>(null);

  const [costKind, setCostKind] = useState<'actual' | 'commit' | 'labor'>('actual');
  const [costWorkType, setCostWorkType] = useState('');
  const [costAmount, setCostAmount] = useState('');
  const [costPeriod, setCostPeriod] = useState(project.asOfDate.slice(0, 7));
  const [costNote, setCostNote] = useState('');
  const [costBusy, setCostBusy] = useState(false);
  const [costError, setCostError] = useState<string | null>(null);

  useEffect(() => {
    if (!data) return;
    setMonths(data.baseline.months.map((month) => ({ ...month })));
    setBaselineLabel(`再ベースライン v${data.baseline.baseline.versionNo + 1}`);
    if (!costWorkType && data.dashboard.workTypes.length > 0) {
      setCostWorkType(data.dashboard.workTypes[0]!.workType);
    }
  }, [data, costWorkType]);

  const original = useMemo(
    () => new Map((data?.baseline.months ?? []).map((month) => [month.monthIndex, month.pvAmount])),
    [data],
  );
  const totalPv = months.reduce((sum, month) => sum + month.pvAmount, 0);
  const changed = months.filter((month) => original.get(month.monthIndex) !== month.pvAmount);
  const bac = data?.dashboard.metrics.bac ?? project.bac;

  async function submitAction(event: React.FormEvent) {
    event.preventDefault();
    if (!cause.trim()) {
      setActionError('原因を入力してください');
      return;
    }
    if (!action.trim()) {
      setActionError('対策を入力してください');
      return;
    }
    setActionBusy(true);
    setActionError(null);
    try {
      const result = await api.createAction(project.id, {
        cause: cause.trim(),
        action: action.trim(),
        owner: owner.trim() || '現場所長',
        dueDate,
        decision: decision.trim(),
      });
      setData((current) => (current ? { ...current, dashboard: result.dashboard } : current));
      setCause('');
      setAction('');
      setDecision('');
      setDueDate('');
      toast.show({ tone: 'ok', title: '対策を保存しました', body: '監査ログに記録しました。' });
    } catch (submitError) {
      setActionError(messageOf(submitError));
    } finally {
      setActionBusy(false);
    }
  }

  async function submitBaseline(event: React.FormEvent) {
    event.preventDefault();
    if (changed.length === 0) {
      setBaselineError('PVの変更がありません。変更する月を入力してください');
      return;
    }
    setBaselineBusy(true);
    setBaselineError(null);
    try {
      const result = await api.createBaseline(project.id, {
        label:
          baselineLabel.trim() || `再ベースライン v${(data?.baseline.baseline.versionNo ?? 1) + 1}`,
        adjustments: changed.map((month) => ({
          monthIndex: month.monthIndex,
          pvAmount: month.pvAmount,
        })),
      });
      await refresh();
      toast.show({
        tone: 'ok',
        title: `ベースライン v${result.baseline.versionNo} を有効化しました`,
        body: '以降のPVは新しいベースラインで計算されます。旧版は保持されています。',
      });
    } catch (submitError) {
      setBaselineError(messageOf(submitError));
    } finally {
      setBaselineBusy(false);
    }
  }

  async function submitCost(event: React.FormEvent) {
    event.preventDefault();
    const amountManYen = Number(costAmount);
    if (!Number.isFinite(amountManYen) || amountManYen <= 0) {
      setCostError('金額は1万円以上で入力してください');
      return;
    }
    if (!/^\d{4}-\d{2}$/.test(costPeriod)) {
      setCostError('対象月は YYYY-MM で入力してください');
      return;
    }
    setCostBusy(true);
    setCostError(null);
    try {
      const dashboard = await api.addCost(project.id, {
        kind: costKind,
        workType: costWorkType,
        amount: Math.round(amountManYen * 10_000),
        period: costPeriod,
        note: costNote.trim(),
      });
      setData((current) => (current ? { ...current, dashboard } : current));
      setCostAmount('');
      setCostNote('');
      toast.show({
        tone: 'ok',
        title: '原価を追加しました',
        body: `AC ${formatOku(dashboard.metrics.ac)} / CPI ${dashboard.metrics.cpi.toFixed(2)} に再計算しました。`,
      });
    } catch (submitError) {
      setCostError(messageOf(submitError));
    } finally {
      setCostBusy(false);
    }
  }

  const header = (
    <PageHeader
      kicker="ACTIONS"
      title="対策・再ベースライン"
      lead="要対策の判定から原因・対策・決定を記録し、必要ならPVを引き直して新しいベースラインを作成する"
      actions={
        <>
          <span className="badge demo">DEMO DATA</span>
          {data ? (
            <span className={`pill ${judgmentTone(data.dashboard.judgment.level)}`}>
              {data.dashboard.judgment.label}
            </span>
          ) : null}
          {data ? <span className="badge">基準 {data.baseline.baseline.label}</span> : null}
        </>
      }
    />
  );

  if (loading && !data) {
    return (
      <>
        {header}
        <div className="grid-2">
          <SkeletonPanel rows={5} />
          <SkeletonPanel rows={6} />
        </div>
      </>
    );
  }

  if (error && !data) {
    return (
      <>
        {header}
        <ErrorPanel message={error} onRetry={() => void refresh()} />
      </>
    );
  }

  if (!data) return <>{header}</>;

  return (
    <div className={`page actions-page tab-${tab}`}>
      {header}
      {toast.toast ? (
        <Toast tone={toast.toast.tone} title={toast.toast.title} onClose={toast.clear}>
          {toast.toast.body}
        </Toast>
      ) : null}

      <Tabs
        items={ACTION_TABS}
        value={tab}
        onChange={(id) => setTab(id as ActionTab)}
        ariaLabel="対策・原価・履歴"
      />

      <div className="grid-2 actions-grid">
        <div className="card pad">
          <div className="section-head" style={{ margin: '0 0 12px' }}>
            <h2>対策を記録</h2>
            <span className="hint">判定: {data.dashboard.judgment.label}</span>
          </div>
          <form onSubmit={submitAction} noValidate>
            <div className="form-grid" style={{ gridTemplateColumns: '1fr' }}>
              <div className="field">
                <label htmlFor="cause">
                  原因<span className="req">必須</span>
                </label>
                <textarea
                  id="cause"
                  value={cause}
                  maxLength={1000}
                  onChange={(event) => setCause(event.target.value)}
                  placeholder="例: 鉄骨建方の遅れ（製作工場の納期遅延）"
                />
              </div>
              <div className="field">
                <label htmlFor="action">
                  対策<span className="req">必須</span>
                </label>
                <textarea
                  id="action"
                  value={action}
                  maxLength={1000}
                  onChange={(event) => setAction(event.target.value)}
                  placeholder="例: 製作工場へ増員を依頼し、週次で納期を確認する"
                />
              </div>
              <div className="form-grid">
                <div className="field">
                  <label htmlFor="owner">責任者</label>
                  <input
                    id="owner"
                    value={owner}
                    onChange={(event) => setOwner(event.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="due">期限</label>
                  <input
                    id="due"
                    type="date"
                    value={dueDate}
                    onChange={(event) => setDueDate(event.target.value)}
                  />
                </div>
              </div>
              <div className="field">
                <label htmlFor="decision">決定・承認</label>
                <input
                  id="decision"
                  value={decision}
                  onChange={(event) => setDecision(event.target.value)}
                  placeholder="例: 経営会議 2026-10-05 承認"
                />
              </div>
            </div>
            {actionError ? <div className="field-error">{actionError}</div> : null}
            <div className="form-foot">
              <button type="submit" className="primary" disabled={actionBusy}>
                {actionBusy ? <Spinner /> : <Icon name="wrench" size={14} />} 対策を保存
              </button>
            </div>
          </form>
        </div>

        <div className="card pad">
          <div className="section-head" style={{ margin: '0 0 8px' }}>
            <h2>再ベースライン</h2>
            <span className="hint">
              現行 {data.baseline.baseline.label} → v{data.baseline.baseline.versionNo + 1}
            </span>
          </div>
          <form onSubmit={submitBaseline}>
            <div className="field" style={{ marginBottom: 10 }}>
              <label htmlFor="baselineLabel">新しいベースライン名</label>
              <input
                id="baselineLabel"
                value={baselineLabel}
                maxLength={120}
                onChange={(event) => setBaselineLabel(event.target.value)}
              />
            </div>
            <div className="table-scroll">
              <table className="baseline-table compact">
                <thead>
                  <tr>
                    <th>月</th>
                    <th className="r">現行PV</th>
                    <th className="r">新PV（億円）</th>
                  </tr>
                </thead>
                <tbody>
                  {months.map((month) => (
                    <tr key={month.monthIndex}>
                      <td>{month.monthIndex}ヶ月目</td>
                      <td className="r num">{formatOku(original.get(month.monthIndex) ?? 0)}</td>
                      <td className="r">
                        <input
                          type="number"
                          step="0.05"
                          min="0"
                          value={(month.pvAmount / 100_000_000).toFixed(2)}
                          onChange={(event) => {
                            const value = Number(event.target.value);
                            setMonths((current) =>
                              current.map((row) =>
                                row.monthIndex === month.monthIndex
                                  ? {
                                      ...row,
                                      pvAmount: Number.isFinite(value)
                                        ? Math.max(0, Math.round(value * 100_000_000))
                                        : 0,
                                    }
                                  : row,
                              ),
                            );
                          }}
                          aria-label={`${month.monthIndex}ヶ月目の新しいPV（億円）`}
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="baseline-summary">
              <span>合計 {formatOku(totalPv)}</span>
              <span className={totalPv === bac ? 'pos' : 'warn'}>
                BAC {formatOku(bac)}（差 {formatSignedOku(totalPv - bac)}）
              </span>
              <span>{changed.length}ヶ月を変更</span>
            </div>
            {totalPv !== bac ? (
              <div className="callout warn" style={{ margin: '8px 0' }}>
                合計がBACと一致していません。再ベースライン後のVAC・EACはこのPVを基準に計算されます。
              </div>
            ) : null}
            {baselineError ? <div className="field-error">{baselineError}</div> : null}
            <div className="form-foot">
              <button
                type="button"
                onClick={() => setMonths(data.baseline.months.map((m) => ({ ...m })))}
              >
                変更を戻す
              </button>
              <button type="submit" className="primary" disabled={baselineBusy}>
                {baselineBusy ? <Spinner /> : <Icon name="refresh" size={14} />} v
                {data.baseline.baseline.versionNo + 1} を作成して有効化
              </button>
            </div>
          </form>
        </div>
      </div>

      <div className="cost-section">
        <div className="section-head">
          <h2>原価の追加入力</h2>
          <span className="hint">実績・コミット・労務推定をACに反映する（追加後に再計算）</span>
        </div>
        <div className="card pad">
          <form onSubmit={submitCost}>
            <div className="form-grid">
              <div className="field">
                <label htmlFor="costKind">種別</label>
                <select
                  id="costKind"
                  value={costKind}
                  onChange={(event) =>
                    setCostKind(event.target.value as 'actual' | 'commit' | 'labor')
                  }
                >
                  <option value="actual">実績原価</option>
                  <option value="commit">コミット原価</option>
                  <option value="labor">労務推定</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="costWorkType">工種</label>
                <select
                  id="costWorkType"
                  value={costWorkType}
                  onChange={(event) => setCostWorkType(event.target.value)}
                >
                  {data.dashboard.workTypes.map((row) => (
                    <option key={row.workType} value={row.workType}>
                      {row.workType}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="costAmount">金額（万円）</label>
                <input
                  id="costAmount"
                  type="number"
                  min={1}
                  step={1}
                  value={costAmount}
                  onChange={(event) => setCostAmount(event.target.value)}
                  placeholder="例: 500"
                />
              </div>
              <div className="field">
                <label htmlFor="costPeriod">対象月</label>
                <input
                  id="costPeriod"
                  type="month"
                  value={costPeriod}
                  onChange={(event) => setCostPeriod(event.target.value)}
                />
              </div>
              <div className="field span-2">
                <label htmlFor="costNote">メモ</label>
                <input
                  id="costNote"
                  value={costNote}
                  maxLength={300}
                  onChange={(event) => setCostNote(event.target.value)}
                />
              </div>
            </div>
            {costError ? <div className="field-error">{costError}</div> : null}
            <div className="form-foot">
              <button type="submit" className="primary" disabled={costBusy}>
                {costBusy ? <Spinner /> : <Icon name="plus" size={14} />} 原価を追加
              </button>
            </div>
          </form>
        </div>
      </div>

      <div className="history-section">
        <div className="section-head">
          <h2>対策の履歴</h2>
          <span className="hint">{data.dashboard.actions.length}件</span>
        </div>
        <div className="card pad">
          <ActionList actions={data.dashboard.actions} />
        </div>
      </div>
    </div>
  );
}
