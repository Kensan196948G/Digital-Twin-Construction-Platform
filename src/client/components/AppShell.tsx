import { useEffect, useState, type ReactNode } from 'react';
import { NavLink } from 'react-router-dom';
import type { MeDto } from '../../shared/types';
import { Icon } from './Icon';
import { formatOku } from '../format';

export interface ProjectLite {
  id: string;
  code: string;
  name: string;
  bac: number;
  asOfDate: string;
}

const NAV = [
  { to: '/', label: 'ダッシュボード', icon: 'grid' as const, end: true },
  { to: '/progress', label: '完了確定', icon: 'check' as const },
  { to: '/actions', label: '対策・再ベースライン', icon: 'wrench' as const, adminOnly: true },
  { to: '/elements', label: '部材・予算の紐づけ', icon: 'link' as const },
  { to: '/audit', label: '監査ログ', icon: 'shield' as const, adminOnly: true },
];

export function AppShell({
  me,
  project,
  onLogout,
  children,
}: {
  me: MeDto;
  project: ProjectLite | null;
  onLogout: () => void;
  children: ReactNode;
}) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  return (
    <div className="layout">
      <aside>
        <div className="brand">
          <div className="brand-mark">5D</div>
          <div>
            <b>5D EVM</b>
            <small>着地見込み</small>
          </div>
        </div>

        <div className="site-card">
          <div className="k">PILOT SITE</div>
          <div className="v">{project?.name ?? '現場が未登録です'}</div>
          <div className="meta">
            {project ? `${project.code} ・ ${project.asOfDate} 時点` : 'Seedを投入してください'}
            <br />
            {project ? `BAC ${formatOku(project.bac, 1)}` : ''}
          </div>
          <div className="live-clock" aria-label="現在時刻">
            <span className="live-dot" />
            LIVE {now.toLocaleTimeString('ja-JP', { hour12: false })}
          </div>
        </div>

        <div className="nav-label">NAVIGATION</div>
        <nav>
          {NAV.filter((item) => !item.adminOnly || me.role === 'admin').map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) => (isActive ? 'active' : undefined)}
            >
              <span className="ico">
                <Icon name={item.icon} size={15} />
              </span>
              {item.label}
            </NavLink>
          ))}
        </nav>

        <div className="nav-label">SESSION</div>
        <div className="session-card">
          <div className="avatar" aria-hidden="true">
            {me.user.slice(0, 1).toUpperCase()}
          </div>
          <div className="session-meta">
            <b>{me.user}</b>
            <small>
              {me.role === 'admin' ? '管理者' : '利用者'} ・ {me.appEnv}
              {me.demoMode ? ' ・ demo' : ''}
            </small>
          </div>
          <button type="button" className="icon-btn" onClick={onLogout} aria-label="ログアウト">
            <Icon name="logout" size={15} />
          </button>
        </div>

        <div className="side-note">
          <b>デモ表示</b>
          <br />
          架空工事のサンプルデータです。実データではありません。
        </div>
      </aside>

      <main className="page-shell">{children}</main>
    </div>
  );
}
