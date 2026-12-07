import { useState } from 'react';
import type { AuditEntryDto } from '../../shared/types';
import { api } from '../api';
import { useApiData } from '../hooks';
import type { ProjectLite } from '../components/AppShell';
import { EmptyState, ErrorPanel, PageHeader, SkeletonPanel } from '../components/States';
import { formatDateTime } from '../format';
import { Icon } from '../components/Icon';

const ACTION_LABEL: Record<string, string> = {
  submit: '起票',
  approve: '承認',
  reject: '却下',
  create: '作成',
  rebaseline: '再ベースライン',
  seed: 'Seed',
};

const ENTITY_LABEL: Record<string, string> = {
  progress_event: '完了確定',
  cost: '原価',
  corrective_action: '対策',
  baseline: 'ベースライン',
  project: '現場',
};

export function AuditPage({ project }: { project: ProjectLite }) {
  const { data, loading, error, refresh } = useApiData<{ entries: AuditEntryDto[] }>(
    () => api.audit(project.id),
    [project.id],
  );
  const [page, setPage] = useState(0);

  const header = (
    <PageHeader
      kicker="AUDIT"
      title="監査ログ"
      lead="完了確定・承認・却下・原価・対策・再ベースラインの操作を追記型で記録する（直近50件）。"
      actions={
        <>
          <span className="badge demo">DEMO DATA</span>
          <span className="badge">{data?.entries.length ?? '—'}件</span>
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
  const pageCount = Math.max(1, Math.ceil(data.entries.length / pageSize));
  const current = Math.min(page, pageCount - 1);
  const visible = data.entries.slice(current * pageSize, current * pageSize + pageSize);

  return (
    <div className="page data-page">
      {header}
      <div className="card table-card">
        {data.entries.length === 0 ? (
          <div className="pad">
            <EmptyState icon="shield" title="監査ログはまだありません">
              完了確定の起票や承認を行うと、ここに記録されます。
            </EmptyState>
          </div>
        ) : (
          <table>
            <thead>
              <tr>
                <th>日時</th>
                <th>操作</th>
                <th>対象</th>
                <th>実行者</th>
                <th>詳細</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((entry) => (
                <tr key={entry.id}>
                  <td className="num">{formatDateTime(entry.createdAt)}</td>
                  <td>
                    <span
                      className={`pill ${
                        entry.action === 'reject'
                          ? 'bad'
                          : entry.action === 'approve'
                            ? 'ok'
                            : 'info'
                      }`}
                    >
                      {ACTION_LABEL[entry.action] ?? entry.action}
                    </span>
                  </td>
                  <td>
                    {ENTITY_LABEL[entry.entity] ?? entry.entity}
                    <span className="cell-sub mono">{entry.entityId.slice(0, 18)}…</span>
                  </td>
                  <td>{entry.actor}</td>
                  <td className="m">{entry.detail || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div className="pager">
        <span>
          {current + 1} / {pageCount} ページ ・ {data.entries.length}件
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
      <div className="note" style={{ marginTop: 0 }}>
        <Icon name="shield" size={12} />{' '}
        MVPではアプリからの追記のみ。DB権限による改ざん防止（WORM）はBacklogです。
      </div>
    </div>
  );
}
