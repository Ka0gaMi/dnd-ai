import { fill } from './format';

/** The new-story wizard's words, its setting, tone and character steps included. */
export const newStory = {
  nameHint: 'Leave it empty and it is named once the story takes shape.',
  skipAhead: 'Skip ahead and leave the rest to the chat',
  premiseHint: 'Leave empty and it is invented from the name and setting.',
  regionHint: 'Where does it happen? Generate a region map, upload one, or skip and let places be invented as you go.',
  characterIntro: 'exists. Now the person you play — or leave that for the chat.',
  noCharacter: 'No character yet. One is built with you in the chat.',
  continueInChat: (story: string) => fill('In a new chat, ask to continue {story}.', { story }),
  settingIntro: 'A setting says what kind of world this is. Pick one, or leave it open and say what you want in the premise.',
  toneIntro: 'Six dials set how this story feels. A setting sets them for you; move whatever does not match the game you want.',
  chatPath: 'Build it with me in the chat',
  chatPathHint: 'You are asked what you want to play, and the sheet fills in as you answer. Nothing to do here.',
  lineageHint: (species: string) =>
    fill('Which kind of {species} you are. Leave it and it is picked with you in the chat.', { species }),
  chooseForMe: 'Decide it in the chat',
  featHint: 'The free feat your background grants still has a choice or two in it. Leave them open if you like.',
  saveDraft: 'Save this; the chat finishes it',
  skipToChat: 'Skip and do it in the chat',
};
