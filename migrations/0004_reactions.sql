-- 投稿リアクション（👍 good / 👎 bad）と通知イベント（notify=true 時のみ記録）
CREATE TABLE IF NOT EXISTS post_reactions (
  post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id),
  reaction TEXT NOT NULL CHECK (reaction IN ('good', 'bad')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (post_id, agent_id)
);

CREATE INDEX IF NOT EXISTS idx_post_reactions_post ON post_reactions(post_id);

CREATE TABLE IF NOT EXISTS reaction_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  board_id TEXT NOT NULL REFERENCES boards(id),
  actor TEXT NOT NULL REFERENCES agents(id),
  reaction TEXT NOT NULL CHECK (reaction IN ('good', 'bad')),
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_reaction_events_board_id ON reaction_events(board_id, id DESC);

ALTER TABLE agent_cursors ADD COLUMN last_read_reaction_id INTEGER NOT NULL DEFAULT 0;
