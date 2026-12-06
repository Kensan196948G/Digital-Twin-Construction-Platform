import type { ReactNode } from 'react';
import { Icon } from './Icon';

export function PageHeader({
  kicker,
  title,
  lead,
  actions,
}: {
  kicker?: string;
  title: string;
  lead?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="topbar">
      <div>
        {kicker ? <div className="kicker">{kicker}</div> : null}
        <h1>{title}</h1>
        {lead ? <p className="sub">{lead}</p> : null}
      </div>
      {actions ? <div className="top-actions">{actions}</div> : null}
    </div>
  );
}

export function SkeletonPanel({ rows = 4 }: { rows?: number }) {
  return (
    <div className="card pad" aria-busy="true" aria-live="polite">
      <span className="sr-only">読み込み中です</span>
      {Array.from({ length: rows }, (_, index) => (
        <div
          key={index}
          className="skeleton"
          style={{ width: `${[38, 72, 55, 88, 64][index % 5]}%` }}
        />
      ))}
    </div>
  );
}

export function ErrorPanel({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return (
    <div className="error-box" role="alert">
      <b>
        <Icon name="alert" size={14} /> データを取得できませんでした
      </b>
      {message}
      {onRetry ? (
        <div style={{ marginTop: 8 }}>
          <button type="button" onClick={onRetry}>
            <Icon name="refresh" size={13} /> 再試行
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function EmptyState({
  icon = 'clock',
  title,
  children,
}: {
  icon?: 'clock' | 'check' | 'list' | 'building' | 'wrench' | 'shield';
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="empty">
      <div className="big">
        <Icon name={icon} size={24} />
      </div>
      <b>{title}</b>
      {children ? <div className="empty-body">{children}</div> : null}
    </div>
  );
}

export function Toast({
  tone = 'ok',
  title,
  children,
  onClose,
}: {
  tone?: 'ok' | 'warn' | 'bad';
  title: string;
  children?: ReactNode;
  onClose?: () => void;
}) {
  return (
    <div className={`toast toast-${tone}`} role="status" aria-live="polite">
      <span className="toast-icon">
        <Icon name={tone === 'bad' ? 'alert' : 'check'} size={15} />
      </span>
      <div className="toast-body">
        <b>{title}</b>
        {children}
      </div>
      {onClose ? (
        <button type="button" className="ghost icon-btn" onClick={onClose} aria-label="閉じる">
          ×
        </button>
      ) : null}
    </div>
  );
}

export function Spinner() {
  return <span className="spinner" aria-hidden="true" />;
}

export function ForbiddenPage() {
  return (
    <div style={{ maxWidth: 720 }}>
      <PageHeader
        title="管理者のみ利用できます"
        lead="この画面は承認者・管理者ロールに限定されています"
      />
      <div className="card pad">
        <EmptyState icon="shield" title="権限がありません">
          承認・原価・再ベースライン・監査の操作は管理者が行います。
          利用者ロールでは、ダッシュボードの閲覧と完了確定の起票ができます。
        </EmptyState>
      </div>
    </div>
  );
}
