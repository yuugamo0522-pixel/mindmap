-- みんなで書く: 書けるリンクと、リンクから入った人
ALTER TABLE maps ADD COLUMN edit_token TEXT;          -- 書けるリンク(無い時は NULL)
CREATE UNIQUE INDEX idx_maps_edit_token ON maps(edit_token);

CREATE TABLE map_members (
  map_id TEXT NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (map_id, user_id)
);
CREATE INDEX idx_members_user ON map_members(user_id);
