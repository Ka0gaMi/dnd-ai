// How a foe treats the fallen and a beaten party, read off its SRD stat block. House rule: these are the table's
// rulings (FS1a), not SRD text; when in doubt a foe leaves the fallen alone and leaves a beaten party for dead.
import type { CreatureStatBlock } from '../srd/data.js';
import { sizeCode } from './grid.js';
import type { Combatant } from './state.js';

/** Mindless: one of these types with this Intelligence or less. */
const MINDLESS = { types: ['construct', 'ooze', 'plant', 'undead'], max_int: 3 } as const;

/**
 * Feeds on the fallen: a trait or an action of one of these names, or a bite that is a saving throw (a vampire's).
 * The creature names are the fallback where a stat block is silent on it.
 */
const FEEDS = {
  names: ['ghoul', 'ghast'],
  traits: ['blood frenzy'],
  actions: ['swallow', 'life drain', 'draining swipe', 'proboscis'],
  save_bite: true,
} as const;

/** What foes of a kind do with a party they beat; the first rule that matches decides. */
export type DefeatKind = 'killed' | 'dragged_off' | 'left' | 'robbed' | 'captured' | 'ransomed' | 'left_for_dead';

const DEFEAT_RULES: Array<{ kind: DefeatKind; name?: RegExp; humanoid?: boolean }> = [
  { kind: 'robbed', name: /\b(bandit|pirate|tough|thug|brigand)\b/i, humanoid: true },
  { kind: 'captured', name: /\b(cultist|cult fanatic)\b/i, humanoid: true },
  { kind: 'ransomed', name: /\b(guard|knight|soldier|warrior infantry|warrior veteran)\b/i, humanoid: true },
];

/** Kinds that treat a beaten party their own way whatever their type, by SRD name. */
const KIN_RULES: Array<{ kind: DefeatKind; name: RegExp }> = [
  { kind: 'robbed', name: /\b(?:hob)?goblin\b/i },
  { kind: 'killed', name: /\bgnoll\b/i },
];

const intOf = (block: CreatureStatBlock): number => block.abilities.int ?? 10;

export function isMindless(block: CreatureStatBlock | null): boolean {
  if (!block) return false;
  return (MINDLESS.types as readonly string[]).includes(block.type.toLowerCase()) && intOf(block) <= MINDLESS.max_int;
}

export function feedsOnFallen(block: CreatureStatBlock | null): boolean {
  if (!block) return false;
  const named = (list: readonly string[], name: string): boolean => list.includes(name.trim().toLowerCase());
  if (named(FEEDS.names, block.name)) return true;
  if (block.traits.some((t) => named(FEEDS.traits, t.name))) return true;
  const actions = [...block.actions, ...block.bonus_actions];
  if (actions.some((a) => named(FEEDS.actions, a.name))) return true;
  return FEEDS.save_bite && actions.some((a) => a.name.toLowerCase() === 'bite' && a.kind === 'action' && /saving throw/i.test(a.text));
}

/**
 * Whether this foe may strike a downed creature this turn: one that feeds on the fallen always may, a mindless
 * one only when no standing enemy is within its movement plus reach. Anything else leaves the fallen alone.
 */
export function strikesTheFallen(foe: Combatant, standingInReachThisTurn: boolean): boolean {
  if (feedsOnFallen(foe.stat_block)) return true;
  return isMindless(foe.stat_block) && !standingInReachThisTurn;
}

/** What foes of this stat block do with a beaten party. */
export function defeatKind(block: CreatureStatBlock | null): DefeatKind {
  if (!block) return 'left_for_dead';
  if (isMindless(block)) return 'killed';
  // A swarm hauls nobody anywhere, whatever its size.
  if (/^swarm of\b/i.test(block.name)) return 'left';
  // Owner's ruling: goblins and hobgoblins strip a beaten party; gnolls kill it.
  const kin = KIN_RULES.find((r) => r.name.test(block.name));
  if (kin) return kin.kind;
  if (block.type.toLowerCase() === 'beast') {
    // A beast big enough to haul a person off does; a smaller one leaves them where they fell.
    return ['L', 'H', 'G'].includes(sizeCode(block.size)) ? 'dragged_off' : 'left';
  }
  const humanoid = block.type.toLowerCase().startsWith('humanoid');
  const rule = DEFEAT_RULES.find((r) => (!r.humanoid || humanoid) && (!r.name || r.name.test(block.name)));
  return rule?.kind ?? 'left_for_dead';
}
