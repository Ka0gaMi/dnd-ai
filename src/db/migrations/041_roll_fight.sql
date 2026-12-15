-- Every die of a fight leaves a roll row: which fight, who rolled, what kind of roll, whether the party could
-- perceive it, and the engine call it belongs to. No foreign keys: an undo deletes combatants a row may name.
ALTER TABLE roll ADD COLUMN encounter_id INTEGER;
ALTER TABLE roll ADD COLUMN combatant_id INTEGER;
ALTER TABLE roll ADD COLUMN roller TEXT;
ALTER TABLE roll ADD COLUMN team TEXT;
ALTER TABLE roll ADD COLUMN roll_type TEXT;
ALTER TABLE roll ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;
-- The combat_undo id of the call that rolled it (0 before the fight's first snapshot), and the newest fight-log
-- line once that call finished: an undo's reverted_log_ids range takes the row back with the call's lines.
ALTER TABLE roll ADD COLUMN call_id INTEGER;
ALTER TABLE roll ADD COLUMN log_id INTEGER;
CREATE INDEX idx_roll_encounter ON roll(encounter_id, id);
