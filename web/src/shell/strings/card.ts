import { fill } from './format';

/** The card frame's words: its slot labels, the badge, the Enter hint and the timer. */
export const card = {
  odds: 'Odds',
  stakes: 'Stakes',
  notices: 'Who notices',
  irreversible: 'Irreversible',
  why: 'Why',
  enter: 'Enter',
  seconds: (seconds: number) => fill('{seconds}s', { seconds }),
  secondsLabel: (seconds: number) => fill('{seconds} seconds left', { seconds }),
};
