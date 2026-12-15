import { fill } from './format';

/** The cards of a fight the window runs: a reaction, the closing card, a death and the tutorial's tips. */
export const fightCards = {
  reaction: {
    kind: 'Reaction',
    who: (name: string) => fill('{name} may react', { name }),
    options: 'What to do',
    sending: 'Sending your answer…',
  },

  closing: {
    label: 'The fight is over',
    heading: {
      victory: 'Victory',
      defeat: 'Defeat',
      retreat: 'The party withdrew',
      other: 'You left this fight',
      none: 'The fight is over',
    } as Record<string, string>,
    left: {
      retreat: 'The party withdrew before the fight was decided.',
      other: 'You left this fight before it was decided.',
    } as Record<string, string>,
    won: 'No foe is left standing.',
    side: (side: string, dealt: number, taken: number) => fill('{side} dealt {dealt} damage and took {taken}.', { side, dealt, taken }),
    /** What these foes do with a beaten party; nothing lasting is applied in a skirmish. */
    defeat: {
      left_for_dead: (by: string) => fill('{by} leaves the fallen for dead where they lie.', { by }),
      robbed: (by: string) => fill('{by} strips the fallen of their coin and gear, then leaves them where they lie.', { by }),
      captured: (by: string) => fill('{by} binds the fallen and carries them off as captives.', { by }),
      ransomed: (by: string) => fill('{by} takes the fallen prisoner, to sell them back to whoever will pay.', { by }),
      killed: (by: string) => fill('{by} makes sure none of the fallen gets up again.', { by }),
      dragged_off: (by: string) => fill('{by} drags the fallen off to its lair.', { by }),
      left: (by: string) => fill('{by} loses interest in the fallen and leaves them where they lie.', { by }),
    } as Record<string, (by: string) => string>,
    otherDefeat: (by: string) => fill('{by} holds the field.', { by }),
    nothingLost: 'Nothing is lost in a skirmish: every character is as they were before the fight.',
    reading: 'Reading the fight record…',
    again: 'Play it again',
    sameField: 'On the same battlefield',
    newField: 'On a new battlefield',
    rewind: 'Rewind to the start of the fight',
    back: 'Back to the skirmishes',
    starting: 'Starting…',
    rewinding: 'Rewinding…',
  },

  death: {
    kind: 'Fallen',
    what: (name: string) => fill('{name} has died.', { name }),
    fightsOn: 'The rest of the party fights on without them.',
    lastWords: 'Last words',
    lastWordsHint: 'Write a line to remember them by, if you like.',
    keep: 'Keep these words',
    kept: 'Kept in the journal.',
    'fight-on': 'Fight on with the others',
    /** Said once to assistive technology when the card is put away. */
    foughtOn: (name: string) => fill('{name}’s card is put away. The fight goes on with the others; the fight’s keys work again.', { name }),
    rewind: 'Rewind to the start of the fight',
    again: 'Play it again',
    back: 'Back to the skirmishes',
  },

  tip: {
    kind: 'Tip',
    gotIt: 'Got it',
    off: 'No more tips',
    key: 'Esc',
    list: {
      turn: {
        title: 'Your turn',
        text: 'Press M, move the cursor with the arrow keys and press M again to walk there. A click on a lit cell does the same.',
      },
      reach: {
        title: 'A foe is in reach',
        text: 'Press A to ready an attack, then Space to strike the chosen foe. Tab picks another foe, and a click on a foe works too.',
      },
      roll: {
        title: 'Rolling the dice',
        text: 'When a card asks for a roll, press Enter to roll it. The result shows on the card, then goes to the dice log.',
      },
      provoke: {
        title: 'Leaving a foe’s reach',
        text: 'The warning means a foe you walk away from may take a swing at you as you go. Disengage first, or take the risk.',
      },
      done: {
        title: 'Ending your turn',
        text: 'Press E or End turn when you are finished. If part of your turn is still unused, you are asked once before it ends.',
      },
      others: {
        title: 'The other side moves',
        text: 'Their turns play out one step at a time. Press Skip to see the rest at once.',
      },
      reaction: {
        title: 'A reaction',
        text: 'A reaction is one quick answer to something a foe just did, once a round. Pick an option on the card, or let it go.',
      },
      down: {
        title: 'Down, not dead',
        text: 'At 0 hit points you make a death saving throw at the start of each turn. Three successes and you are stable; three failures and you die.',
      },
    },
  },
};
