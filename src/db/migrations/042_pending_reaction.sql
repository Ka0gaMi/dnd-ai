-- A reaction card the player answers in a window-run fight: who may react, what set it off, the options as
-- the player reads them, and the answer once given. The engine call that raised it waits on the answer.
CREATE TABLE pending_reaction (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id  INTEGER NOT NULL REFERENCES campaign(id),
  encounter_id INTEGER NOT NULL REFERENCES encounter(id),
  round        INTEGER NOT NULL,
  kind         TEXT NOT NULL,
  reactor_id   INTEGER NOT NULL,
  reactor_name TEXT NOT NULL,
  trigger_id   INTEGER,
  trigger_text TEXT NOT NULL,
  options_json TEXT NOT NULL,
  created_at   TEXT NOT NULL,
  answered_at  TEXT,
  choice       TEXT,
  source       TEXT
);

CREATE INDEX pending_reaction_open ON pending_reaction (campaign_id, answered_at);
