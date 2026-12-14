import { fill } from './format';

/** The character sheet's words. */
export const character = {
  draftWaiting: (draft: string) => fill('This character is still being finished: {draft}.', { draft }),
  none: 'No character yet. Ask in the chat to start character creation.',
  levelUpWaiting: 'Level-up available. Ask in the chat for your options.',
};
