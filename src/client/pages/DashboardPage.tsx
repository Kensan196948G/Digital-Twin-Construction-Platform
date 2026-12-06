import type { DashboardDto, MeDto } from '../../shared/types';
import { api } from '../api';
import { messageOf, useApiData, useToast } from '../hooks';
import type { ProjectLite } from '../components/AppShell';
import { PageHeader, ErrorPanel, SkeletonPanel, Toast } from '../components/States';
import {
  ActionList,
  CostBreakdownPanel,
  EacPanel,
  JudgmentBanner,
  KpiCard,
  LinkIntegrityCard,
  PendingList,
  TrendChart,
  WorkTypeTable,
} from '../components/DashboardParts';
import {
  deltaTone,
  formatOku,
  formatPercent,
  formatRatio,
  formatSignedOku,
  judgmentTone,
} from '../format';
import { useState } from 'react';

function metricTone(value: number, warn: number, bad: number): 'ok' | 'warn' | 'bad' {
  if (value < bad) return 'bad';
  if (value < warn) return 'warn';
  return 'ok';
}

export function DashboardPage({ project, me }: { project: ProjectLite; me: MeDto }) {
  const { data, loading, error, refresh, setData } = useApiData<DashboardDto>(
    () => api.dashboard(project.id),
    [project.id],
  );
  const toast = useToast();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [recalculating, setRecalculating] = useState(false);

  async function decide(id: string, decision: 'approve' | 'reject') {
    setBusyId(id);
    try {
      const next = decision === 'approve' ? await api.approveEvent(id) : await api.rejectEvent(id);
      setData(next);
      toast.show({
        tone: 'ok',
        title: decision === 'approve' ? '承認しました' : '却下しました',
        body:
          decision === 'approve'
            ? `EV ${formatOku(next.metrics.ev)} / 判定 ${next.judgment.label} に更新しました。`
            : 'EVは変更していません。監査ログに記録しました。',
      });
    } catch (actionError) {
      toast.show({ tone: 'bad', title: '操作に失敗しました', body: messageOf(actionError) });
    } finally {
      setBusyId(null);
    }
  }

  async function recalculate() {
    setRecalculating(true);
    try {
      const next = await api.recalculate(project.id);
      setData(next);
      toast.show({
        tone: 'ok',
        title: '再計算しました',
        body: `基準日 ${next.asOf} のスナップショットを保存しました。`,
      });
    } catch (recalcError) {
      toast.show({ tone: 'bad', title: '再計算に失敗しました', body: messageOf(recalcError) });
    } finally {
      setRecalculating(false);
    }
  }

  const header = (
    <PageHeader
      kicker="DASHBOARD"
      title="現場ダッシュボード"
      lead="部材の完了確定からEVを自動計上し、CPI・SPI・EAC 3シナリオを日次で確認する"
      actions={
        <>
          <span className="badge demo">DEMO DATA</span>
          <span className="badge">{data?.asOf ?? project.asOfDate} 時点</span>
          <span className="badge">基準 {data?.baseline.label ?? 'v1'}</span>
          <button type="button" onClick={recalculate} disabled={recalculating}>
            {recalculating ? '再計算中…' : '再計算'}
          </button>
        </>
      }
    />
  );

  if (loading && !data) {
    return (
      <>
        {header}
        <SkeletonPanel rows={3} />
        <div style={{ height: 12 }} />
        <SkeletonPanel rows={4} />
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

  const previous = data.trend.length > 1 ? data.trend[data.trend.length - 2]! : null;
  const cpiDelta = previous ? data.metrics.cpi - previous.cpi : 0;
  const spiDelta = previous ? data.metrics.spi - previous.spi : 0;
  const progress = data.metrics.bac > 0 ? data.metrics.ev / data.metrics.bac : 0;

  return (
    <>
      {header}
      {toast.toast ? (
        <Toast tone={toast.toast.tone} title={toast.toast.title} onClose={toast.clear}>
          {toast.toast.body}
        </Toast>
      ) : null}

      <JudgmentBanner judgment={data.judgment} asOf={data.asOf} pendingCount={data.pending.count} />
      {data.judgment.dataQuality.flagged ? (
        <div className="callout warn">
          <b>参考値:</b> {data.judgment.dataQuality.reasons.join(' / ')}
        </div>
      ) : null}

      <div className="kpis">
        <KpiCard
          label="CPI"
          icon="spark"
          value={formatRatio(data.metrics.cpi)}
          sub="EV ÷ AC ・ 1円あたりの出来高"
          tone={metricTone(data.metrics.cpi, 0.95, 0.9)}
          delta={
            previous
              ? {
                  value: `${cpiDelta >= 0 ? '+' : '−'}${Math.abs(cpiDelta).toFixed(2)}`,
                  tone: deltaTone(cpiDelta),
                }
              : undefined
          }
        />
        <KpiCard
          label="SPI"
          icon="clock"
          value={formatRatio(data.metrics.spi)}
          sub="EV ÷ PV ・ 計画に対する進捗"
          tone={metricTone(data.metrics.spi, 0.95, 0.9)}
          delta={
            previous
              ? {
                  value: `${spiDelta >= 0 ? '+' : '−'}${Math.abs(spiDelta).toFixed(2)}`,
                  tone: deltaTone(spiDelta),
                }
              : undefined
          }
        />
        <KpiCard
          label="標準EAC"
          icon="building"
          value={formatOku(data.metrics.eacExp)}
          sub={`VAC ${formatSignedOku(data.metrics.vacExp)} ・ BAC ${formatOku(data.metrics.bac)}`}
          tone={data.metrics.eacExp > data.metrics.bac * 1.05 ? 'bad' : 'ok'}
        />
        <KpiCard
          label="TCPI"
          icon="alert"
          value={formatRatio(data.metrics.tcpi)}
          sub="残工事に必要な効率（1.10超で補助シグナル）"
          tone={data.metrics.tcpi > 1.1 ? 'warn' : 'ok'}
        />
        <KpiCard
          label="出来高（EV）"
          icon="grid"
          value={formatOku(data.metrics.ev)}
          sub={`予算 ${formatOku(data.metrics.bac)} ・ 進捗 ${formatPercent(progress, 0)}`}
        />
      </div>

      <div className="section-head">
        <h2>着地見込みと原価</h2>
        <span className="hint">
          EACは管理会計上の見込み。会計上の見積総原価とは経理手続きで突合する
        </span>
      </div>
      <div className="grid-2">
        <EacPanel metrics={data.metrics} />
        <CostBreakdownPanel metrics={data.metrics} breakdown={data.costBreakdown} />
      </div>

      <div className="section-head">
        <h2>PV・EV・ACの推移</h2>
        <span className="hint">保存済みスナップショット＋当日 ・ 直近26点</span>
      </div>
      <TrendChart points={data.trend} />

      <div className="section-head">
        <h2>工種別の予算・出来高・原価</h2>
        <span className="hint">差異 = EV − AC ・ 進捗 = EV ÷ 予算</span>
      </div>
      <WorkTypeTable rows={data.workTypes} />

      <div className="grid-2" style={{ marginTop: 16 }}>
        <div className="card pad">
          <div className="section-head" style={{ margin: '0 0 8px' }}>
            <h2>承認待ちの完了確定</h2>
            <span className="hint">{data.pending.count}件</span>
          </div>
          <PendingList
            items={data.pending.items}
            busyId={busyId}
            onDecide={decide}
            canApprove={me.role === 'admin'}
            compact
          />
          <div className="note">
            承認するとこの現場を即時再計算し、スナップショットを保存します（二者確認）。
          </div>
        </div>
        <div className="card pad">
          <div className="section-head" style={{ margin: '0 0 8px' }}>
            <h2>対策の記録</h2>
            <span className="hint">{data.actions.length}件</span>
          </div>
          <ActionList actions={data.actions.slice(0, 4)} />
        </div>
      </div>

      <div className="section-head">
        <h2>マスタの健全性</h2>
        <span className="hint">予算の紐づけ率はBACのうち部材・按分ルールに紐づいた金額の割合</span>
      </div>
      <LinkIntegrityCard
        linkedBudgetAmount={data.linkIntegrity.linkedBudgetAmount}
        linkRatePct={data.linkIntegrity.linkRatePct}
        brokenLinks={data.linkIntegrity.brokenLinks}
      />

      <p className="note" style={{ marginTop: 22 }}>
        判定 {data.judgment.label}（{judgmentTone(data.judgment.level)}）。 基準日 {data.asOf} /
        ベースライン {data.baseline.label} / 部材 {data.counts.elements}件 / 承認済みイベント{' '}
        {data.counts.approvedEvents}件。
      </p>
    </>
  );
}
