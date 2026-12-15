import { fill } from './format';

/** The battle panel's words. */
export const battle = {
  pickOne: 'Say in the chat which one you take.',
  undo: {
    ask: 'Undo last action',
    confirm: 'Take it back',
    done: 'Took back the last action.',
  },
  /** The strip under the map in a fight the window runs. */
  turn: {
    label: 'Turn controls',
    whose: (name: string) => fill('{name}’s turn', { name }),
    movement: (feet: number) => fill('{feet} ft of movement left', { feet }),
    economy: {
      action: 'Action',
      bonus: 'Bonus Action',
      reaction: 'Reaction',
    },
    ready: 'ready',
    used: 'used',
    economyLabel: 'What is left this turn',
    attacks: 'Attacks',
    actions: 'Actions',
    armed: (name: string) => fill('{name} is ready: pick a foe on the map.', { name }),
    endTurn: 'End turn',
    waiting: (name: string) => fill('Waiting for {name}…', { name }),
    nobody: 'No one is up.',
    sending: 'Resolving…',
    showing: (name: string) => fill('Showing {name}’s turn', { name }),
    skip: 'Skip to now',
    skipLabel: 'Show the rest of the other side’s turns at once',
    noAttack: 'No attack is left this turn.',
    pickAttack: 'Pick an attack: more than one is ready.',
    /** What the fight waits for, and who is down, in words beside the colour. */
    reaction: (name: string) => fill('{name} may react: the fight waits for your answer on the card below.', { name }),
    down: (name: string) => fill('{name} is down at 0 hit points and makes a death saving throw at the start of each turn.', { name }),
    dead: (name: string) => fill('{name} has died.', { name }),
    stalled: (name: string) => fill('The fight has stopped on {name}’s turn.', { name }),
    resume: 'Continue the fight',
  },
  /** The end-turn nudge: asked once, in place, when part of the turn is unused. */
  nudge: {
    ask: (unused: string) => fill('{unused} still unused.', { unused }),
    both: (first: string, second: string) => fill('{first} and {second}', { first, second }),
    endAnyway: 'End the turn anyway',
    keepPlaying: 'Keep playing',
    dontAsk: 'Don’t ask again in this fight',
  },
  /** What a move would do, in the server's numbers. */
  move: {
    path: (cost: number, left: number) => fill('{cost} ft there, {left} ft left after', { cost, left }),
    provokesOne: (name: string) => fill('Leaves {name}’s reach: it may attack', { name }),
    provokesMany: (names: string) => fill('Leaves the reach of {names}: each may attack', { names }),
    stopsAt: (x: number, y: number) => fill('Stops early at {x},{y}', { x, y }),
    unreachable: 'Out of reach this turn.',
    paused: (names: string) => fill('The move stopped: {names} may react.', { names }),
    cursor: 'Move mode: arrow keys move the cursor, M or Space moves there, Escape cancels.',
  },
  /** What an attack on the hovered foe would be, in the server's words. */
  aim: {
    at: (name: string, feet: number) => fill('{name}, {feet} ft away', { name, feet }),
    range: {
      reach: 'In reach',
      normal: 'In range',
      long: 'Long range',
      out: 'Out of range',
    },
    cover: {
      none: '',
      half: 'Half cover',
      'three-quarters': 'Three-quarters cover',
      total: 'Total cover',
    },
    noSight: 'No line of sight',
    advantage: 'Advantage',
    disadvantage: 'Disadvantage',
    because: (what: string, reasons: string) => fill('{what}: {reasons}', { what, reasons }),
    cannot: 'This attack cannot be made.',
  },
  /** The fight's keys, listed on the turn bar. */
  keys: {
    title: 'Keys',
    list: [
      { key: 'M', what: 'Move mode; M or Space again moves to the cursor' },
      { key: '← ↑ → ↓', what: 'Move the cell cursor' },
      { key: 'A', what: 'Ready the first attack; again for the next' },
      { key: 'Tab', what: 'With an attack ready: the next foe (Shift+Tab: the last)' },
      { key: 'Space', what: 'Attack the chosen foe, or move to the cursor' },
      { key: 'E', what: 'End the turn' },
      { key: 'Esc', what: 'Cancel' },
    ],
  },
  map: {
    title: 'Battlefield',
    foot: '5 ft per cell · hover a cell for what stands there',
    footWindow: 'click a lit cell to move there, or a foe to attack it',
  },
};
