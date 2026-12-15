-- How a window-run fight ended beyond its outcome (JSON, e.g. what the foes did with a beaten party), and whether the engine plays the party.
ALTER TABLE encounter ADD COLUMN outcome_detail TEXT NULL;
ALTER TABLE encounter ADD COLUMN auto_party INTEGER NOT NULL DEFAULT 0 CHECK (auto_party IN (0, 1));
