import { useState } from 'react';
import { api } from '../api';
import { messageOf } from '../hooks';
import { Icon } from '../components/Icon';
import { Spinner } from '../components/States';

export function LoginPage({ onLoggedIn }: { onLoggedIn: () => void }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!password) {
      setError('パスワードを入力してください');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.login(password);
      onLoggedIn();
    } catch (loginError) {
      setError(messageOf(loginError));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login-page">
      <div className="login-panel">
        <div className="login-brand">
          <div className="brand-mark">5D</div>
          <div>
            <b>5D EVM</b>
            <small>出来高と原価をつなぐ着地見込み</small>
          </div>
        </div>

        <div className="login-hero">
          <div className="kicker">PERSONAL MVP ・ DEMO DATA</div>
          <h1>着地を、毎日読む。</h1>
          <p>
            BIM部材の完了確定からEVを自動計上し、CPI・SPI・EAC 3シナリオ・判定・対策までを
            1つの画面で確認できます。掲載している数値はすべて架空のデモデータです。
          </p>
          <ul className="login-points">
            <li>
              <Icon name="check" size={14} /> 完了確定 → 承認 → EV再計算
            </li>
            <li>
              <Icon name="grid" size={14} /> CPI / SPI / EAC 3シナリオ
            </li>
            <li>
              <Icon name="wrench" size={14} /> 判定 → 対策 → 再ベースライン
            </li>
          </ul>
        </div>

        <form className="login-form" onSubmit={submit}>
          <label htmlFor="password">パスワード</label>
          <input
            id="password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="ログインパスワード"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? 'login-error' : undefined}
            autoFocus
          />
          {error ? (
            <div className="field-error" id="login-error" role="alert">
              <Icon name="alert" size={12} /> {error}
            </div>
          ) : null}
          <button type="submit" className="primary login-submit" disabled={busy}>
            {busy ? <Spinner /> : <Icon name="shield" size={15} />} ログイン
          </button>
        </form>

        <div className="login-note">
          単一利用者向けのMVPです。認証情報は運営から別途共有されます。
        </div>
      </div>
      <div className="login-side" aria-hidden="true">
        <div className="login-side-grid" />
        <div className="login-side-card">
          <div className="mini-k">判定</div>
          <div className="login-side-value">要対策</div>
          <div className="login-side-sub">SPI 0.80 / 標準EAC 11.0億円</div>
        </div>
        <div className="login-side-card">
          <div className="mini-k">完了確定</div>
          <div className="login-side-value">+0.50億円</div>
          <div className="login-side-sub">承認でEVに即時反映</div>
        </div>
      </div>
    </div>
  );
}

export function AccessGatePage() {
  return (
    <div className="boot-screen" role="alert">
      <div className="brand-mark">5D</div>
      <h1 style={{ fontSize: 20, margin: 0, color: 'var(--fg)' }}>
        Cloudflare Accessの認証が必要です
      </h1>
      <p style={{ maxWidth: 440, textAlign: 'center', margin: 0 }}>
        このアプリは許可された2名だけが利用できます。Accessの認証が完了していないか、
        アカウントがアプリに登録されていません。管理者に連絡してください。
      </p>
    </div>
  );
}

export function BootScreen() {
  return (
    <div className="boot-screen" role="status" aria-live="polite">
      <div className="brand-mark">5D</div>
      <Spinner />
      <span>読み込み中です</span>
    </div>
  );
}
