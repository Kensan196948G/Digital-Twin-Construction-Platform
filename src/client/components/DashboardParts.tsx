import type {
  ActionDto,
  CostBreakdownDto,
  JudgmentDto,
  MetricsDto,
  ProgressEventDto,
  TrendPointDto,
  WorkTypeRowDto,
} from '../../shared/types';
import {
  EVENT_LABEL,
  formatDate,
  formatOku,
  formatPercent,
  formatRatio,
  formatSignedOku,
  judgmentTone,
  RULE_LABEL,
} from '../format';
import { Icon, type IconName } from './Icon';
import { EmptyState, Spinner } from './States';

export function JudgmentBanner({
  judgment,
  asOf,
  pendingCount,
}: {
  judgment: JudgmentDto;
  asOf: string;
  pendingCount: number;
}) {
  const tone = judgmentTone(judgment.level);
  return (
    <section className={`judgment judgment-${tone}`} aria-label="判定">
      <div>
        <div className="label">
          <span className="dot" />
          {judgment.label}
        </div>
        <ul>
          {judgment.reasons.map((reason) => (
            <li key={reason}>{reason}</li>
          ))}
        </ul>
      </div>
      <div className="side">
        <b>判定の根拠</b>
        {judgment.level === 'watch'
          ? `0.95未満が${judgment.belowWarnDays}日継続（${judgment.warnDaysRequired}日以上で要注意）`
          : `0.95未満の継続 ${judgment.belowWarnDays}日`}
        <br />
        未承認の完了確定 {pendingCount}件
        <br />
        基準日 {asOf}
        {judgment.dataQuality.flagged ? (
          <>
            <br />
            <span className="pill warn">参考値</span>
          </>
        ) : (
          <>
            <br />
            データ鮮度: 参考値なし
          </>
        )}
      </div>
    </section>
  );
}

export function KpiCard({
  label,
  value,
  sub,
  tone = 'neutral',
  icon,
  delta,
}: {
  label: string;
  value: string;
  sub: string;
  tone?: 'ok' | 'warn' | 'bad' | 'neutral';
  icon?: IconName;
  delta?: { value: string; tone: 'ok' | 'warn' | 'bad' | 'neutral' };
}) {
  return (
    <div className="kpi">
      <div className="k">
        <span>
          {icon ? <Icon name={icon} size={13} /> : null} {label}
        </span>
        {delta ? <span className={`delta delta-${delta.tone}`}>{delta.value}</span> : null}
      </div>
      <div className={`v v-${tone}`}>{value}</div>
      <div className="d">{sub}</div>
    </div>
  );
}

export function EacPanel({ metrics }: { metrics: MetricsDto }) {
  const scale = Math.max(metrics.eacPess, metrics.bac * 1.06);
  const rows = [
    { name: '楽観', note: '残りは計画効率に戻る', value: metrics.eacOpt, className: 'bar-neutral' },
    {
      name: '標準',
      note: '今の効率が続く',
      value: metrics.eacExp,
      className: metrics.eacExp > metrics.bac * 1.05 ? 'bar-bad' : 'bar-warn',
    },
    {
      name: '悲観',
      note: '遅れ挽回の突貫で割高',
      value: metrics.eacPess,
      className: 'bar-critical',
    },
  ];
  return (
    <div className="card pad">
      {rows.map((row) => (
        <div className="eac-row" key={row.name}>
          <div className="name">
            {row.name}
            <small>{row.note}</small>
          </div>
          <div className="bar" role="img" aria-label={`${row.name} ${formatOku(row.value)}`}>
            <span
              className={row.className}
              style={{ width: `${Math.max(6, Math.min(100, (row.value / scale) * 100))}%` }}
            />
          </div>
          <div className="val">{formatOku(row.value)}</div>
        </div>
      ))}
      <div className="eac-foot">
        <span>BAC {formatOku(metrics.bac)}</span>
        <span className={metrics.vacExp < 0 ? 'neg' : 'pos'}>
          VAC（標準） {formatSignedOku(metrics.vacExp)}
        </span>
      </div>
    </div>
  );
}

export function CostBreakdownPanel({
  metrics,
  breakdown,
}: {
  metrics: MetricsDto;
  breakdown: CostBreakdownDto;
}) {
  return (
    <div className="card pad">
      <div className="grid-3 tight">
        <div>
          <div className="mini-k">AC合計</div>
          <div className="mini-v">{formatOku(metrics.ac)}</div>
        </div>
        <div>
          <div className="mini-k">CV</div>
          <div className={`mini-v ${metrics.cv < 0 ? 'neg' : 'pos'}`}>
            {formatSignedOku(metrics.cv)}
          </div>
        </div>
        <div>
          <div className="mini-k">SV</div>
          <div className={`mini-v ${metrics.sv < 0 ? 'neg' : 'pos'}`}>
            {formatSignedOku(metrics.sv)}
          </div>
        </div>
      </div>
      <table className="compact">
        <thead>
          <tr>
            <th>ACの内訳</th>
            <th className="r">金額</th>
            <th className="r">比率</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>実績原価（請求・確定）</td>
            <td className="r num">{formatOku(breakdown.actual)}</td>
            <td className="r num">
              {formatPercent(metrics.ac > 0 ? breakdown.actual / metrics.ac : 0, 1)}
            </td>
          </tr>
          <tr>
            <td>コミット原価（出来高相当分）</td>
            <td className="r num">{formatOku(breakdown.commitAdjusted)}</td>
            <td className="r num">
              {formatPercent(metrics.ac > 0 ? breakdown.commitAdjusted / metrics.ac : 0, 1)}
            </td>
          </tr>
          <tr>
            <td>労務推定（日報 × 標準単価）</td>
            <td className="r num">{formatOku(breakdown.labor)}</td>
            <td className="r num">
              {formatPercent(metrics.ac > 0 ? breakdown.labor / metrics.ac : 0, 1)}
            </td>
          </tr>
        </tbody>
      </table>
      <div className="note">
        推定ACの比率 {formatPercent(breakdown.estimatedRatio, 1)}。
        50%以上、または未承認が5件超のとき「参考値」フラグを表示します。
      </div>
    </div>
  );
}

function niceMax(value: number): number {
  const oku = value / 100_000_000;
  return Math.max(1, Math.ceil(oku)) * 100_000_000;
}

export function TrendChart({ points }: { points: TrendPointDto[] }) {
  if (points.length === 0) {
    return (
      <div className="card pad">
        <EmptyState icon="list" title="まだスナップショットがありません">
          完了確定を承認すると、その日の指標が保存されます。
        </EmptyState>
      </div>
    );
  }
  const width = 900;
  const height = 220;
  const left = 54;
  const right = 870;
  const top = 20;
  const bottom = 190;
  const max = niceMax(Math.max(...points.map((p) => Math.max(p.pv, p.ev, p.ac))));
  const x = (index: number) =>
    points.length === 1
      ? (left + right) / 2
      : left + (index * (right - left)) / (points.length - 1);
  const y = (value: number) => bottom - (value / max) * (bottom - top);
  const line = (key: 'pv' | 'ev' | 'ac') =>
    points.map((point, index) => `${x(index).toFixed(1)},${y(point[key]).toFixed(1)}`).join(' ');
  const labels = [0, Math.floor((points.length - 1) / 2), points.length - 1].filter(
    (value, index, array) => array.indexOf(value) === index,
  );
  const last = points[points.length - 1]!;

  return (
    <div className="card chart-wrap">
      <div className="chart-legend">
        <span>
          <i className="legend-pv" />
          PV（計画）
        </span>
        <span>
          <i className="legend-ev" />
          EV（出来高）
        </span>
        <span>
          <i className="legend-ac" />
          AC（原価）
        </span>
        <span className="legend-note">単位: 億円 ・ 最新 {formatDate(last.date)}</span>
      </div>
      <div className="chart-scroll">
        <svg
          className="chart"
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label={`PV・EV・ACの推移。最新はPV ${formatOku(last.pv)}、EV ${formatOku(last.ev)}、AC ${formatOku(last.ac)}`}
        >
          {[0, 0.25, 0.5, 0.75, 1].map((ratio) => {
            const value = max * (1 - ratio);
            const py = top + ratio * (bottom - top);
            return (
              <g key={ratio}>
                <line
                  x1={left}
                  y1={py}
                  x2={right}
                  y2={py}
                  className={ratio === 1 ? 'axis-line' : 'grid-line'}
                />
                <text x={16} y={py + 3}>
                  {(value / 100_000_000).toFixed(1).replace(/\.0$/, '')}
                </text>
              </g>
            );
          })}
          <polyline className="chart-line line-pv" pathLength={1} points={line('pv')} />
          <polyline className="chart-line line-ev" pathLength={1} points={line('ev')} />
          <polyline className="chart-line line-ac" pathLength={1} points={line('ac')} />
          <circle cx={x(points.length - 1)} cy={y(last.pv)} r={3.2} className="dot-pv">
            <title>{`PV ${formatOku(last.pv)}`}</title>
          </circle>
          <circle cx={x(points.length - 1)} cy={y(last.ev)} r={3.2} className="dot-ev">
            <title>{`EV ${formatOku(last.ev)}`}</title>
          </circle>
          <circle cx={x(points.length - 1)} cy={y(last.ac)} r={3.2} className="dot-ac">
            <title>{`AC ${formatOku(last.ac)}`}</title>
          </circle>
          {labels.map((index) => (
            <text
              key={index}
              x={x(index)}
              y={210}
              textAnchor={index === 0 ? 'start' : index === points.length - 1 ? 'end' : 'middle'}
            >
              {formatDate(points[index]!.date)}
            </text>
          ))}
        </svg>
      </div>
    </div>
  );
}

export function WorkTypeTable({ rows }: { rows: WorkTypeRowDto[] }) {
  const total = rows.reduce(
    (acc, row) => ({
      budget: acc.budget + row.budget,
      ev: acc.ev + row.ev,
      ac: acc.ac + row.ac,
      variance: acc.variance + row.variance,
    }),
    { budget: 0, ev: 0, ac: 0, variance: 0 },
  );
  return (
    <div className="card table-card">
      <table>
        <thead>
          <tr>
            <th>工種</th>
            <th className="r">予算</th>
            <th className="r">EV</th>
            <th className="r">AC</th>
            <th className="r">差異</th>
            <th className="r">進捗</th>
            <th>EV計上ルール</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.workType}>
              <td>{row.workType}</td>
              <td className="r num">{formatOku(row.budget)}</td>
              <td className="r num">{formatOku(row.ev)}</td>
              <td className="r num">{formatOku(row.ac)}</td>
              <td className={`r num ${row.variance < 0 ? 'neg' : 'pos'}`}>
                {formatSignedOku(row.variance)}
              </td>
              <td className="r num">
                <div className="progress-cell">
                  <span>{row.progressPct}%</span>
                  <span className="progress-track">
                    <span style={{ width: `${Math.min(100, row.progressPct)}%` }} />
                  </span>
                </div>
              </td>
              <td>
                <span className="pill neutral">{RULE_LABEL[row.rule]}</span>
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <td>合計</td>
            <td className="r num">{formatOku(total.budget)}</td>
            <td className="r num">{formatOku(total.ev)}</td>
            <td className="r num">{formatOku(total.ac)}</td>
            <td className={`r num ${total.variance < 0 ? 'neg' : 'pos'}`}>
              {formatSignedOku(total.variance)}
            </td>
            <td className="r num">
              {formatPercent(total.budget > 0 ? total.ev / total.budget : 0, 0)}
            </td>
            <td />
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

export function PendingList({
  items,
  busyId,
  onDecide,
  canApprove = true,
  compact = false,
}: {
  items: ProgressEventDto[];
  busyId: string | null;
  onDecide: (id: string, decision: 'approve' | 'reject') => void;
  canApprove?: boolean;
  compact?: boolean;
}) {
  if (items.length === 0) {
    return (
      <EmptyState icon="check" title="承認待ちはありません">
        完了確定を起票すると、ここに表示されます。
      </EmptyState>
    );
  }
  return (
    <div className="list">
      {items.map((event) => (
        <div className="list-item" key={event.id}>
          <div>
            <div className="t">
              {event.elementName} <span className="pill info">{EVENT_LABEL[event.eventType]}</span>
            </div>
            <div className="m">
              {formatDate(event.occurredOn)} ・ {event.submittedBy}
              {event.evidenceRef ? ' ・ 証跡あり' : ''}
              {!compact && event.note ? ` ・ ${event.note}` : ''}
            </div>
          </div>
          {canApprove ? (
            <div className="btn-row">
              <button
                type="button"
                className="primary"
                disabled={busyId === event.id}
                onClick={() => onDecide(event.id, 'approve')}
              >
                {busyId === event.id ? <Spinner /> : null} 承認
              </button>
              <button
                type="button"
                className="danger"
                disabled={busyId === event.id}
                onClick={() => onDecide(event.id, 'reject')}
              >
                却下
              </button>
            </div>
          ) : (
            <span className="pill neutral">承認は管理者</span>
          )}
        </div>
      ))}
    </div>
  );
}

export function ActionList({ actions }: { actions: ActionDto[] }) {
  if (actions.length === 0) {
    return (
      <EmptyState icon="wrench" title="対策はまだ記録されていません">
        要対策の判定から、原因・対策・決定者・期限を記録できます。
      </EmptyState>
    );
  }
  return (
    <div className="list">
      {actions.map((action) => (
        <div className="list-item" key={action.id}>
          <div>
            <div className="t">
              {action.cause}{' '}
              <span className={`pill ${action.status === 'open' ? 'warn' : 'ok'}`}>
                {action.status === 'open' ? '対応中' : '完了'}
              </span>
            </div>
            <div className="m">
              {action.action} ・ 責任者 {action.owner}
              {action.dueDate ? ` ・ 期限 ${formatDate(action.dueDate)}` : ''}
            </div>
            {action.decision ? <div className="m">決定: {action.decision}</div> : null}
          </div>
          <div className="m num">{formatDate(action.createdAt)}</div>
        </div>
      ))}
    </div>
  );
}

export function LinkIntegrityCard({
  linkedBudgetAmount,
  linkRatePct,
  brokenLinks,
}: {
  linkedBudgetAmount: number;
  linkRatePct: number;
  brokenLinks: string[];
}) {
  return (
    <div className="card pad">
      <div className="link-rate">
        <div>
          <div className="mini-k">予算の紐づけ率</div>
          <div className={`mini-v ${linkRatePct >= 90 ? 'pos' : 'warn'}`}>{linkRatePct}%</div>
          <div className="note" style={{ marginTop: 2 }}>
            紐づけ済み {formatOku(linkedBudgetAmount)} / BC基準のうち部材・按分ルールに紐づいた金額
          </div>
        </div>
        <div className="link-meter" role="img" aria-label={`紐づけ率 ${linkRatePct}%`}>
          <span style={{ width: `${Math.min(100, linkRatePct)}%` }} />
        </div>
      </div>
      {brokenLinks.length > 0 ? (
        <div className="error-box" style={{ marginTop: 10 }}>
          <b>紐づけの不整合 {brokenLinks.length}件</b>
          <ul className="tight-list">
            {brokenLinks.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        </div>
      ) : (
        <div className="note" style={{ marginTop: 8 }}>
          <Icon name="check" size={12} /> 部材と予算の按分率に不整合はありません。
        </div>
      )}
    </div>
  );
}

export { formatRatio };
