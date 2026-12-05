-- マインドマップ: 最初の形
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL DEFAULT '',
  picture TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,            -- セッション鍵の SHA-256(鍵そのものは保存しない)
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX idx_sessions_user ON sessions(user_id);

CREATE TABLE maps (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT '',
  doc TEXT NOT NULL,              -- JSON: {v, title, nodes:[{i,p,t,c?,s?}], layout?, collapsed?}
  preview TEXT NOT NULL DEFAULT '{}',
  version INTEGER NOT NULL DEFAULT 1,
  share_token TEXT UNIQUE,        -- 見るだけのリンク(無い時は NULL)
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER              -- 消したら印だけ付ける(元に戻せるように)
);
CREATE INDEX idx_maps_user ON maps(user_id, deleted_at, updated_at);

CREATE TABLE ai_usage (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL,              -- YYYY-MM-DD(UTC)
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, day)
);
