-- Incremental migration: existing CMS tables and rows are retained.
PRAGMA foreign_keys = ON;
CREATE TABLE content_sources (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 filename TEXT NOT NULL, file_hash TEXT NOT NULL UNIQUE, r2_key TEXT NOT NULL,
 raw_text TEXT NOT NULL, parsed_json TEXT NOT NULL, imported_by TEXT NOT NULL,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE ai_contents (
 id INTEGER PRIMARY KEY AUTOINCREMENT, source_id INTEGER UNIQUE REFERENCES content_sources(id),
 title_zh TEXT NOT NULL DEFAULT '', title_en TEXT NOT NULL DEFAULT '',
 category_zh TEXT NOT NULL DEFAULT '', category_en TEXT NOT NULL DEFAULT '',
 summary_zh TEXT NOT NULL DEFAULT '', summary_en TEXT NOT NULL DEFAULT '',
 content_zh TEXT NOT NULL DEFAULT '', content_en TEXT NOT NULL DEFAULT '',
 seo_title TEXT NOT NULL DEFAULT '', seo_description TEXT NOT NULL DEFAULT '',
 keywords TEXT NOT NULL DEFAULT '[]', image TEXT NOT NULL DEFAULT '', image_prompt TEXT NOT NULL DEFAULT '',
 image_suggestions TEXT NOT NULL DEFAULT '[]', internal_links TEXT NOT NULL DEFAULT '[]',
 warnings TEXT NOT NULL DEFAULT '[]',
 status TEXT NOT NULL DEFAULT 'imported' CHECK(status IN ('imported','processing','draft','pending_review','approved','scheduled','published','failed','archived')),
 version INTEGER NOT NULL DEFAULT 1, reviewed_version INTEGER, reviewed_by TEXT, reviewed_at TEXT,
 news_id INTEGER UNIQUE REFERENCES news(id), scheduled_at TEXT, operation_token TEXT,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
ALTER TABLE news ADD COLUMN ai_content_id INTEGER REFERENCES ai_contents(id);
ALTER TABLE news ADD COLUMN seo_title TEXT NOT NULL DEFAULT '';
ALTER TABLE news ADD COLUMN seo_description TEXT NOT NULL DEFAULT '';
ALTER TABLE news ADD COLUMN keywords TEXT NOT NULL DEFAULT '[]';
ALTER TABLE news ADD COLUMN published_at TEXT;
CREATE UNIQUE INDEX news_ai_content_unique ON news(ai_content_id) WHERE ai_content_id IS NOT NULL;
CREATE INDEX ai_contents_status_date ON ai_contents(status,created_at);
CREATE TABLE ai_tasks (
 id INTEGER PRIMARY KEY AUTOINCREMENT, content_id INTEGER NOT NULL REFERENCES ai_contents(id),
 type TEXT NOT NULL, status TEXT NOT NULL, model TEXT NOT NULL DEFAULT '', version INTEGER NOT NULL,
 input_snapshot TEXT NOT NULL, output_snapshot TEXT NOT NULL DEFAULT '', error TEXT,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')), completed_at TEXT
);
CREATE TABLE ai_reviews (
 id INTEGER PRIMARY KEY AUTOINCREMENT, content_id INTEGER NOT NULL REFERENCES ai_contents(id),
 decision TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', version INTEGER NOT NULL,
 reviewer TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE ai_schedules (
 id INTEGER PRIMARY KEY AUTOINCREMENT, content_id INTEGER NOT NULL REFERENCES ai_contents(id),
 version INTEGER NOT NULL, status TEXT NOT NULL CHECK(status IN ('pending','running','retry','published','cancelled','failed')),
 scheduled_at TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT, next_retry_at TEXT,
 lease_token TEXT, lease_until TEXT,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX ai_schedule_one_active ON ai_schedules(content_id) WHERE status IN ('pending','running','retry');
CREATE INDEX ai_schedule_due ON ai_schedules(status,scheduled_at,next_retry_at,lease_until);
CREATE TABLE ai_publish_logs (
 id INTEGER PRIMARY KEY AUTOINCREMENT, content_id INTEGER REFERENCES ai_contents(id), schedule_id INTEGER REFERENCES ai_schedules(id),
 status TEXT NOT NULL, message TEXT NOT NULL, attempt INTEGER NOT NULL DEFAULT 0,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE ai_images (
 id INTEGER PRIMARY KEY AUTOINCREMENT, content_id INTEGER NOT NULL REFERENCES ai_contents(id),
 url TEXT NOT NULL, r2_key TEXT, prompt TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE ai_facts (
 id INTEGER PRIMARY KEY AUTOINCREMENT, statement TEXT NOT NULL, confirmed INTEGER NOT NULL DEFAULT 1,
 confirmed_by TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
 updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE ai_config (id INTEGER PRIMARY KEY CHECK(id=1), config_json TEXT NOT NULL DEFAULT '{}', updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
INSERT INTO ai_config(id) VALUES(1);
-- Publication safety is checked inside a single D1 batch by the publisher; no public publisher route exists.

-- Admin login rate limiter used by the independently upgraded existing auth routes.
CREATE TABLE IF NOT EXISTS admin_login_attempts (
 bucket_key TEXT PRIMARY KEY,
 attempts INTEGER NOT NULL DEFAULT 0,
 window_start INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_admin_login_attempts_window ON admin_login_attempts(window_start);
