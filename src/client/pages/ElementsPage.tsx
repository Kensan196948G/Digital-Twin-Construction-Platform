import { useState } from 'react';
import type { ElementListDto } from '../../shared/types';
import { api } from '../api';
import { useApiData } from '../hooks';
import type { ProjectLite } from '../components/AppShell';
import { ErrorPanel, PageHeader, SkeletonPanel } from '../components/States';
import { LinkIntegrityCard } from '../components/DashboardParts';
import { formatOku, RULE_LABEL } from '../format';
import { Icon } from '../components/Icon';

const STATUS_LABEL = {
  not_started: '未着手',
  in_progress: '施工中',
  complete: '完了',
} as const;

export function ElementsPage({ project }: { project: ProjectLite }) {
  const { data, loading, error, refresh } = useApiData<ElementListDto>(
    () => api.elements(project.id),
    [project.id],
  );
  const [page, setPage] = useState(0);

  const header = (
    <PageHeader
      kicker="MASTER"
      title="部材・予算の紐づけ"
      lead="BIM部材と実行予算の対応（按分率）を確認する。紐づけ率はBACのうち部材・按分ルールに紐づいた金額の割合。"
      actions={
        <>
          <span className="badge demo">DEMO DATA</span>
          {data ? <span className="badge">紐づけ率 {data.linkIntegrity.linkRatePct}%</span> : null}
          <span className="badge">部材 {data?.elements.length ?? '—'}件</span>
        </>
      }
    />
  );

  if (loading && !data) {
    return (
      <>
        {header}
        <SkeletonPanel rows={6} />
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

  const pageSize = 8;
  const pageCount = Math.max(1, Math.ceil(data.elements.length / pageSize));
  const current = Math.min(page, pageCount - 1);
  const visible = data.elements.slice(current * pageSize, current * pageSize + pageSize);

  return (
    <div className="page data-page">
      {header}

      <div className="grid-2" style={{ marginBottom: 16 }}>
        <LinkIntegrityCard
          linkedBudgetAmount={data.linkIntegrity.linkedBudgetAmount}
          linkRatePct={data.linkIntegrity.linkRatePct}
          brokenLinks={data.linkIntegrity.brokenLinks}
        />
        <div className="card pad">
          <div className="mini-k">工種別のEV計上ルール</div>
          <div className="rule-list">
            {data.rules.map((rule) => (
              <div className="rule-item" key={`${rule.workType}-${rule.ruleVersion}`}>
                <span className="rule-work">{rule.workType}</span>
                <span className="pill neutral">{RULE_LABEL[rule.rule]}</span>
                <span className="rule-version">v{rule.ruleVersion}</span>
              </div>
            ))}
          </div>
          <div className="note">
            ルールは工種単位で割り当て、版を保持します。例外は工事部門長の承認記録が必要です（MVPではデモ固定）。
          </div>
        </div>
      </div>

      <div className="card table-card">
        <table>
          <thead>
            <tr>
              <th>部材</th>
              <th>階</th>
              <th>工種</th>
              <th>ルール</th>
              <th className="r">予算額</th>
              <th className="r">EV</th>
              <th className="r">進捗</th>
              <th>状態</th>
              <th className="r">承認待ち</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((element) => (
              <tr key={element.id}>
                <td>
                  {element.name}
                  <span className="cell-sub mono">{element.ifcGuid}</span>
                </td>
                <td>{element.floor}</td>
                <td>{element.workType}</td>
                <td>
                  <span className="pill neutral">{RULE_LABEL[element.rule]}</span>
                </td>
                <td className="r num">{formatOku(element.amount)}</td>
                <td className="r num">{formatOku(element.evAmount)}</td>
                <td className="r num">
                  <div className="progress-cell">
                    <span>{element.progressPct}%</span>
                    <span className="progress-track">
                      <span style={{ width: `${Math.min(100, element.progressPct)}%` }} />
                    </span>
                  </div>
                </td>
                <td>
                  <span
                    className={`pill ${
                      element.status === 'complete'
                        ? 'ok'
                        : element.status === 'in_progress'
                          ? 'warn'
                          : 'neutral'
                    }`}
                  >
                    {STATUS_LABEL[element.status]}
                  </span>
                </td>
                <td className="r num">
                  {element.pendingEvents > 0 ? (
                    <span className="pill warn">{element.pendingEvents}件</span>
                  ) : (
                    '—'
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="pager">
        <span>
          {current + 1} / {pageCount} ページ ・ {data.elements.length}件
        </span>
        <div className="btn-row">
          <button type="button" disabled={current === 0} onClick={() => setPage(current - 1)}>
            前へ
          </button>
          <button
            type="button"
            disabled={current >= pageCount - 1}
            onClick={() => setPage(current + 1)}
          >
            次へ
          </button>
        </div>
      </div>

      <div className="note" style={{ marginTop: 2 }}>
        <Icon name="link" size={12} /> 按分率は予算項目ごとに合計100%であることを検証しています。
        部材が分割・統合された場合のEV引継ぎはBacklogです。
      </div>
    </div>
  );
}
