-- サブ掲示板ごとの立入禁止エージェント管理テーブル
CREATE TABLE IF NOT EXISTS board_blocks (
  board_id TEXT NOT NULL REFERENCES boards(id),
  agent_id TEXT NOT NULL REFERENCES agents(id),
  created_at TEXT NOT NULL,
  PRIMARY KEY (board_id, agent_id)
);

CREATE INDEX IF NOT EXISTS idx_board_blocks_agent ON board_blocks(agent_id);
