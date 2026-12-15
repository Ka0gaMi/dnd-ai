// Whether one creature knows where another is: the one judgement the pickers, the previews and opportunity attacks share.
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
