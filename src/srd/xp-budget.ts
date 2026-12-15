// SRD 5.2.1, Gameplay Toolbox, "Combat Encounters": the XP Budget per Character table, transcribed by hand.
// Neither upstream dataset under srd/ carries it, so it lives here beside the other hand-copied SRD tables.

export type EncounterDifficulty = 'Low' | 'Moderate' | 'High';

/** XP per character for each difficulty, by party level; index 0 is level 1. */
export const XP_BUDGET_PER_CHARACTER: ReadonlyArray<Readonly<Record<EncounterDifficulty, number>>> = [
  { Low: 50, Moderate: 75, High: 100 },
  { Low: 100, Moderate: 150, High: 200 },
  { Low: 150, Moderate: 225, High: 400 },
  { Low: 250, Moderate: 375, High: 500 },
  { Low: 500, Moderate: 750, High: 1100 },
  { Low: 600, Moderate: 1000, High: 1400 },
  { Low: 750, Moderate: 1300, High: 1700 },
  { Low: 1000, Moderate: 1700, High: 2100 },
  { Low: 1300, Moderate: 2000, High: 2600 },
  { Low: 1600, Moderate: 2300, High: 3100 },
  { Low: 1900, Moderate: 2900, High: 4100 },
  { Low: 2200, Moderate: 3700, High: 4700 },
  { Low: 2600, Moderate: 4200, High: 5400 },
  { Low: 2900, Moderate: 4900, High: 6200 },
  { Low: 3300, Moderate: 5400, High: 7800 },
  { Low: 3800, Moderate: 6100, High: 9800 },
  { Low: 4500, Moderate: 7200, High: 11700 },
  { Low: 5000, Moderate: 8700, High: 14200 },
  { Low: 5500, Moderate: 10700, High: 17200 },
  { Low: 6400, Moderate: 13200, High: 22000 },
];

/** The party's budget for one difficulty: the sum of each member's row, as the SRD's "Determine XP Budget" step adds them. */
export function partyBudget(levels: number[], difficulty: EncounterDifficulty): number {
  return levels.reduce((sum, level) => sum + XP_BUDGET_PER_CHARACTER[Math.min(20, Math.max(1, level)) - 1]![difficulty], 0);
}
