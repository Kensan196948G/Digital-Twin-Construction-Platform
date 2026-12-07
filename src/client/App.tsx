import { useEffect, useState } from 'react';
import { Route, Routes } from 'react-router-dom';
import type { MeDto } from '../shared/types';
import { api, onUnauthorized } from './api';
import { AppShell, type ProjectLite } from './components/AppShell';
import { AccessGatePage, BootScreen, LoginPage } from './pages/LoginPage';
import { DashboardPage } from './pages/DashboardPage';
import { ProgressPage } from './pages/ProgressPage';
import { ActionsPage } from './pages/ActionsPage';
import { ElementsPage } from './pages/ElementsPage';
import { AuditPage } from './pages/AuditPage';
import {
  EmptyState,
  ErrorPanel,
  ForbiddenPage,
  PageHeader,
  SkeletonPanel,
} from './components/States';

export default function App() {
  const [me, setMe] = useState<MeDto | null | undefined>(undefined);
  const [authMode, setAuthMode] = useState<'password' | 'access' | 'oidc' | null>(null);
  const [projects, setProjects] = useState<ProjectLite[] | null>(null);
  const [projectError, setProjectError] = useState<string | null>(null);
  const [projectsReload, setProjectsReload] = useState(0);

  useEffect(() => onUnauthorized(() => setMe(null)), []);

  useEffect(() => {
    let cancelled = false;
    api
      .authMode()
      .then((response) => {
        if (!cancelled) setAuthMode(response.mode);
      })
      .catch(() => {
        if (!cancelled) setAuthMode('password');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    api
      .me()
      .then((value) => {
        if (!cancelled) setMe(value);
      })
      .catch(() => {
        if (!cancelled) setMe(null);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!me) return;
    let cancelled = false;
    setProjects(null);
    api
      .projects()
      .then((response) => {
        if (!cancelled) {
          setProjects(response.projects);
          setProjectError(null);
        }
      })
      .catch((error: Error) => {
        if (!cancelled) setProjectError(error.message);
      });
    return () => {
      cancelled = true;
    };
  }, [me, projectsReload]);

  async function handleLogout() {
    try {
      await api.logout();
    } finally {
      setMe(null);
      setProjects(null);
    }
  }

  if (me === undefined || authMode === null) return <BootScreen />;
  if (me === null) {
    if (authMode === 'access') return <AccessGatePage />;
    return (
      <LoginPage
        mode={authMode}
        onLoggedIn={() => {
          api
            .me()
            .then(setMe)
            .catch(() => setMe(null));
        }}
      />
    );
  }

  const project = projects?.[0] ?? null;

  return (
    <AppShell me={me} project={project} onLogout={handleLogout}>
      {projects === null && !projectError ? (
        <>
          <PageHeader title="読み込み中" lead="現場データを準備しています" />
          <SkeletonPanel rows={5} />
        </>
      ) : projectError ? (
        <ErrorPanel
          message={projectError}
          onRetry={() => {
            setProjectError(null);
            setProjects(null);
            setProjectsReload((value) => value + 1);
          }}
        />
      ) : !project ? (
        <div style={{ maxWidth: 720 }}>
          <PageHeader title="現場が未登録です" lead="デモデータを投入すると画面を操作できます" />
          <div className="card pad">
            <EmptyState icon="building" title="現場データがありません">
              DBのMigrationとSeedを実行してください。Previewでは管理者がSeedを投入します。
            </EmptyState>
          </div>
        </div>
      ) : (
        <Routes>
          <Route path="/" element={<DashboardPage project={project} me={me} />} />
          <Route path="/progress" element={<ProgressPage project={project} me={me} />} />
          <Route
            path="/actions"
            element={me.role === 'admin' ? <ActionsPage project={project} /> : <ForbiddenPage />}
          />
          <Route path="/elements" element={<ElementsPage project={project} />} />
          <Route
            path="/audit"
            element={me.role === 'admin' ? <AuditPage project={project} /> : <ForbiddenPage />}
          />
          <Route path="*" element={<DashboardPage project={project} me={me} />} />
        </Routes>
      )}
    </AppShell>
  );
}
