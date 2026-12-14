import { fill } from './format';

/** The decision card's words. */
export const decision = {
  kind: 'Decision',
  timedOut: 'The game stopped waiting and moved on. Your answer still counts.',
  level: (level: string) => fill('Level {level}', { level }),
  nothingAtLevel: 'Nothing new at this level.',
  clauseStatus: 'Clause status',
  noNumbers: 'Nothing here has a number to change.',
  accept: 'Accept',
  reject: 'Reject',
  edit: 'Edit',
  acceptEdited: 'Accept edited',
  cancel: 'Cancel',
  close: 'Close',
};
