// Picking a skirmish's foes: the SRD bestiary as the window lists it, the player's own foe list, and how hard it is.
import { xpForCr } from '../combat/engine-core.js';
import type { CreatureStatBlock } from '../srd/data.js';
import * as srd from '../srd/data.js';
import { partyBudget, type EncounterDifficulty } from '../srd/xp-budget.js';
import type { SkirmishFoe, SkirmishMember } from './scenarios.js';

/** The limits on a player's own foe list. */
export const FOE_LIMITS = { per_entry: 8, total: 12, entries: 6 } as const;

/** A refusal the player reads, with the HTTP status its route answers. */
export class SkirmishRefusal extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
    this.name = 'SkirmishRefusal';
  }
}

export interface BestiaryEntry {
  name: string;
  cr: number;
  type: string;
  size: string;
}

let blocks: CreatureStatBlock[] | null = null;
const allBlocks = (): CreatureStatBlock[] => (blocks ??= srd.creatures().map((c) => srd.creatureStatBlock(c)));

/** Every SRD creature by name, challenge rating, type and size, filtered by a name fragment when one is given. */
export function bestiary(query = ''): BestiaryEntry[] {
  const q = query.trim().toLowerCase();
  return allBlocks()
    .filter((b) => !q || b.name.toLowerCase().includes(q))
    .map((b) => ({ name: b.name, cr: b.cr, type: b.type, size: b.size }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The stat block of exactly this creature name, or undefined: a player's pick never falls back to a near match. */
export function exactCreature(name: string): CreatureStatBlock | undefined {
  const wanted = name.trim().toLowerCase();
  return allBlocks().find((b) => b.name.toLowerCase() === wanted);
}

/** Checks a player's own foe list against the bestiary and the limits, refusing before anything is built. */
export function checkFoes(foes: Array<{ creature: string; count: number }>): SkirmishFoe[] {
  if (foes.length === 0) throw new SkirmishRefusal('Pick at least one creature to fight.');
  if (foes.length > FOE_LIMITS.entries) {
    throw new SkirmishRefusal(`Pick at most ${FOE_LIMITS.entries} different creatures; remove some and try again.`);
  }
  const total = foes.reduce((sum, f) => sum + f.count, 0);
  if (total > FOE_LIMITS.total) {
    throw new SkirmishRefusal(`A skirmish holds at most ${FOE_LIMITS.total} foes in all; lower the counts and try again.`);
  }
  return foes.map((f) => {
    const block = exactCreature(f.creature);
    if (!block) throw new SkirmishRefusal(`There is no creature called "${f.creature}" in the bestiary. Search the bestiary and pick a name from it.`);
    if (!Number.isInteger(f.count) || f.count < 1 || f.count > FOE_LIMITS.per_entry) {
      throw new SkirmishRefusal(`Pick between 1 and ${FOE_LIMITS.per_entry} of ${block.name}.`);
    }
    return { creature: block.name, count: f.count };
  });
}

/** The foes' total XP as the SRD's encounter budget counts it: each creature's XP by challenge rating, added up. */
export function foesXp(foes: SkirmishFoe[]): number {
  return foes.reduce((sum, f) => sum + xpForCr(exactCreature(f.creature)?.cr ?? 0) * f.count, 0);
}

export type DifficultyWord = EncounterDifficulty | 'Beyond High';

/** The SRD's word for this fight: the lowest difficulty whose party budget covers the foes, or beyond High. */
export function difficultyOf(party: SkirmishMember[], foes: SkirmishFoe[]): DifficultyWord {
  const levels = party.map((m) => m.level);
  const xp = foesXp(foes);
  for (const word of ['Low', 'Moderate', 'High'] as const) if (xp <= partyBudget(levels, word)) return word;
  return 'Beyond High';
}
