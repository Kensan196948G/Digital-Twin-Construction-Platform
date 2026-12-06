-- Cloudflare Access の認証済みメールと、アプリ内ロールを対応付ける。
-- Access（外側）は許可メールのみを通し、このテーブル（内側）が admin / user を決める。
-- 追加型Migration。既存テーブルへの変更なし。

CREATE TABLE IF NOT EXISTS app_users (
  email TEXT PRIMARY KEY,
  role TEXT NOT NULL CHECK (role IN ('admin', 'user')),
  display_name TEXT NOT NULL DEFAULT '',
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS ix_app_users_role
  ON app_users (role);
