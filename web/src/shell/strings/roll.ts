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
  /** A fight's roll in the dice log: who rolled it and what kind of roll it was. */
  label: (roller: string, kind: string) => fill('{roller} · {kind}', { roller, kind }),
  kinds: {
    attack: 'attack',
    save: 'save',
    check: 'check',
    damage: 'damage',
    healing: 'healing',
    initiative: 'initiative',
    death_save: 'death save',
    other: 'other',
  } as Record<string, string>,
};
