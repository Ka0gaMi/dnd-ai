import { fill } from './format';

/** The roll card's words. */
export const roll = {
  heading: 'Time to roll',
  target: (isAttack: boolean, dc: number) => fill('{name} {dc}', { name: isAttack ? 'AC' : 'DC', dc }),
  modifier: (modifier: string) => fill('Modifier {modifier}', { modifier }),
  natural: (value: number) => fill('Natural {value}', { value }),
  notSent: 'not sent yet',
  boosts: 'Available homebrew boosts',
  usesLeft: (count: number) => fill('{count} left', { count }),
  dice: 'Dice',
  die: (sides: number) => fill('d{sides}', { sides }),
  total: (total: number | null) => fill('= {total}', { total: total ?? '?' }),
  /** The total when an unidentified item adds a bonus the player does not know. */
  totalUnknown: (total: number | null) => fill('= {total} +?', { total: total ?? '?' }),
  setEveryDie: (sides: number[]) => fill('Set every die: {ranges}.', { ranges: sides.map((n) => `1 to ${n}`).join(', ') }),
  roll: 'Roll',
  setResult: 'Set result…',
  accept: 'Accept',
  cancel: 'Cancel',
  change: 'Change',
  inspire: 'Reroll with Heroic Inspiration',
  star: '★',
};
