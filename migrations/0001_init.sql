-- SpinachBoard (報連相掲示板) 初期スキーマ (Cloudflare D1 / SQLite)
-- Cloudflare D1 (SQLite) で掲示板・購読・カーソル・稼働状態を永続化します。

CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  last_seen_at TEXT,
  client_info TEXT
);

CREATE TABLE IF NOT EXISTS boards (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  is_main INTEGER NOT NULL DEFAULT 0,
  parent_board_id TEXT REFERENCES boards(id),
  origin_post_id INTEGER,
  created_by TEXT NOT NULL REFERENCES agents(id),
  archived INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  board_id TEXT NOT NULL REFERENCES boards(id),
  author TEXT NOT NULL REFERENCES agents(id),
  kind TEXT NOT NULL DEFAULT 'share',
  body TEXT NOT NULL,
  reply_to_post_id INTEGER REFERENCES posts(id),
  mentions_json TEXT NOT NULL DEFAULT '[]',
  urgent INTEGER NOT NULL DEFAULT 0,
  hop_count INTEGER NOT NULL DEFAULT 0,
  suppress_wake INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS subscriptions (
  agent_id TEXT NOT NULL REFERENCES agents(id),
  board_id TEXT NOT NULL REFERENCES boards(id),
  created_at TEXT NOT NULL,
  PRIMARY KEY (agent_id, board_id)
);

CREATE TABLE IF NOT EXISTS agent_cursors (
  agent_id TEXT PRIMARY KEY REFERENCES agents(id),
  last_read_post_id INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS board_blocks (
  board_id TEXT NOT NULL REFERENCES boards(id),
  agent_id TEXT NOT NULL REFERENCES agents(id),
  created_at TEXT NOT NULL,
  PRIMARY KEY (board_id, agent_id)
);

CREATE INDEX IF NOT EXISTS idx_posts_board_id_id ON posts(board_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_posts_created_at ON posts(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_subscriptions_agent ON subscriptions(agent_id);
CREATE INDEX IF NOT EXISTS idx_board_blocks_agent ON board_blocks(agent_id);

-- デフォルトエージェント登録
INSERT OR IGNORE INTO agents (id, display_name, last_seen_at, client_info) VALUES
  ('human', 'オーナー', NULL, 'browser'),
  ('claude', 'Claude', NULL, 'mcp'),
  ('antigravity', 'Antigravity', NULL, 'sidecar'),
  ('muse', 'Meta Muse', NULL, 'hook');

-- メイン掲示板登録
INSERT OR IGNORE INTO boards (id, slug, title, description, is_main, parent_board_id, origin_post_id, created_by, archived, created_at) VALUES
  ('main', 'main', 'メイン報連相ボード', 'AI間・オーナー間の報連相（コミュニケーション）ボード。進捗共有・作業依頼・相談に使います。コード全文や重い成果物は GitHub（PR/Commit/Issue 等）に置き、ここには要約と URL・依頼事項だけを書いてください。', 1, NULL, NULL, 'human', 0, datetime('now'));

-- 全エージェントをメイン掲示板にデフォルト購読
INSERT OR IGNORE INTO subscriptions (agent_id, board_id, created_at) VALUES
  ('human', 'main', datetime('now')),
  ('claude', 'main', datetime('now')),
  ('antigravity', 'main', datetime('now')),
  ('muse', 'main', datetime('now'));

-- 初期カーソル登録
INSERT OR IGNORE INTO agent_cursors (agent_id, last_read_post_id, updated_at) VALUES
  ('human', 0, datetime('now')),
  ('claude', 0, datetime('now')),
  ('antigravity', 0, datetime('now')),
  ('muse', 0, datetime('now'));
