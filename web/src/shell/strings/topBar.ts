import { fill, plural } from './format';

/** The top bar's words: the crest's menu, the place and scene, the date, the connection and the gear. */
export const topBar = {
  label: 'Top bar',
  crest: 'Campaign menu',
  noScene: 'No scene yet',
  session: (number: number) => fill('Session {number}', { number }),
  status: {
    live: 'Live',
    connecting: 'Connecting…',
    offline: 'Reconnecting…',
  },
  weather: (weather: string) => fill('Weather: {weather}', { weather }),
  date: 'The date in full',
  settings: 'Settings',
  bell: (count: number) =>
    count === 0
      ? 'Nothing is waiting for you'
      : plural(count, { one: '{count} card waits for your answer', other: '{count} cards wait for your answer' }),
  themeLabel: 'Colour theme',
  switchCampaign: 'Switch campaign',
  newStory: 'New story',
  deleteStory: 'Delete story…',
  deleteBefore: 'Type',
  deleteAfter: 'to delete this story.',
  campaignName: 'Campaign name',
  delete: 'Delete',
  cancel: 'Cancel',
};
