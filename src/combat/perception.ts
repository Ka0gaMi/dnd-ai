// Whether one creature knows where another is: the one judgement the pickers, the previews and opportunity attacks share.
import type { RollSource } from './features/types.js';
import { distanceBetween } from './grid.js';
import type { Combatant } from './state.js';

/** The feet of Blindsight or Truesight a stat block lists: the senses that see an Invisible creature within their range. */
function seesInvisibleFt(c: Combatant): number {
  let best = 0;
  for (const sense of c.stat_block?.senses ?? []) {
    const found = /\b(?:blindsight|truesight)\s+(\d+)\s*f(?:ee)?t/i.exec(sense);
    if (found) best = Math.max(best, Number(found[1]));
  }
  return best;
}

/**
 * A creature the actor knows is there: never one the table hides, nor a foe that is hidden, nor an Invisible foe
 * beyond the Blindsight or Truesight the actor's stat block lists.
 */
export function perceives(actor: Combatant, other: Combatant): boolean {
  if (other.id === actor.id) return true;
  if (!other.visible) return false;
  if (other.team === actor.team) return true;
  if (other.flags.hidden) return false;
  if (!other.conditions.includes('invisible')) return true;
  const sees = seesInvisibleFt(actor);
  return sees > 0 && distanceBetween(actor, other) <= sees;
}

/** Whether the viewer's own senses reach the other: a hidden foe no, an Invisible creature only within Blindsight or Truesight. */
function canSee(viewer: Combatant, other: Combatant): boolean {
  if (other.id === viewer.id) return true;
  if (other.team !== viewer.team && other.flags.hidden) return false;
  if (!other.conditions.includes('invisible')) return true;
  const sees = seesInvisibleFt(viewer);
  return sees > 0 && distanceBetween(viewer, other) <= sees;
}

/**
 * The target as an attack roll reads it: an Invisible one the attacker's senses reach loses that condition's
 * Disadvantage, and a hidden one that is not Invisible brings it. SRD 5.2.1, Unseen Attackers and Targets: "When you make an attack roll against a target you can't see, you have Disadvantage on the roll."
 */
export function attackTargetSight(attacker: Combatant, target: Combatant): { target: Combatant; unseen: RollSource | null } {
  const invisible = target.conditions.includes('invisible');
  if (canSee(attacker, target)) {
    return { target: invisible ? { ...target, conditions: target.conditions.filter((c) => c !== 'invisible') } : target, unseen: null };
  }
  // The Invisible condition already carries this Disadvantage; only a creature hidden without it needs one added.
  return { target, unseen: invisible ? null : { advantage: 'disadvantage', note: 'the target cannot be seen' } };
}
