-- Drawing-to-5D 第2段階（社内サーバ版）: 現場・版・メンバーのサーバ保存。
-- PostgreSQL / SQLite(D1) 共通。型は TEXT / INTEGER のみ、日付は ISO-8601 文字列。
-- 現場JSON（schema d25/1.0）は版ごとに payload として保存し、サーバ側で検証・ハッシュ照合する。
-- 再実行可能（CREATE ... IF NOT EXISTS）。

CREATE TABLE IF NOT EXISTS d25_sites (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  site_type TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  current_version_id TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived'))
);
CREATE INDEX IF NOT EXISTS ix_d25_sites_code ON d25_sites (code);

CREATE TABLE IF NOT EXISTS d25_site_versions (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL REFERENCES d25_sites(id) ON DELETE CASCADE,
  version_no INTEGER NOT NULL CHECK (version_no > 0),
  payload TEXT NOT NULL,
  checksum TEXT NOT NULL,
  schema_version TEXT NOT NULL,
  audit_head TEXT NOT NULL,
  audit_count INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  UNIQUE (site_id, version_no)
);
CREATE INDEX IF NOT EXISTS ix_d25_versions_site
  ON d25_site_versions (site_id, version_no DESC);

CREATE TABLE IF NOT EXISTS d25_site_members (
  site_id TEXT NOT NULL REFERENCES d25_sites(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('site-staff', 'owner', 'cost', 'dx', 'viewer')),
  created_at TEXT NOT NULL,
  PRIMARY KEY (site_id, email)
);
CREATE INDEX IF NOT EXISTS ix_d25_members_email ON d25_site_members (email);
