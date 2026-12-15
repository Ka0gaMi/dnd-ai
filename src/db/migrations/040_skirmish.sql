-- A skirmish: a throwaway save holding one seeded party and one window-run fight, with the recipe that
-- builds the same fight again (scenario, its options, the chosen foes, terrain, map size and seed).
CREATE TABLE skirmish (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id INTEGER NOT NULL UNIQUE REFERENCES campaign(id),
  scenario    TEXT NOT NULL,
  recipe_json TEXT NOT NULL,
  created_at  TEXT NOT NULL
);
