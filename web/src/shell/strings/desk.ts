import { fill } from './format';

/** The desk's words: the stage and its tabs, the trail, the party rail, the reference drawer and the dock. */
export const desk = {
  tabs: {
    scene: 'Scene',
    map: 'Map',
    chronicle: 'Chronicle',
  },
  stageLabel: 'Stage',
  fight: {
    label: 'During the fight',
    battle: 'Battle',
    story: 'Story',
    key: 'm',
  },
  trail: {
    label: 'Trail',
    shelf: 'Campaigns',
    campaign: 'Campaign',
    newStory: 'New story',
    settings: 'Settings',
    gallery: 'Gallery',
    page: {
      place: 'Place',
      person: 'Person',
      organisation: 'Organisation',
      entry: 'Entry',
    },
  },
  rail: {
    label: 'Party',
    you: 'You',
    hp: 'HP',
    open: (name: string) => fill('Open the sheet of {name}', { name }),
    noName: 'Your character',
    down: 'Down',
    dead: 'Dead',
  },
  drawer: {
    label: 'Reference',
    tabsLabel: 'Reference tabs',
    tabs: {
      sheet: 'Sheet',
      journal: 'Journal',
      codex: 'Codex',
      rules: 'Rules',
      dice: 'Dice',
      world: 'World',
    },
    fold: 'Fold to ribbons',
  },
  dock: {
    label: 'Waiting for your answer',
    behind: 'Also waiting',
    arrived: (kind: string, what: string) => fill('{kind}: {what}', { kind, what }),
  },
  chronicle: {
    title: 'Chronicle',
    empty: 'No chapter has closed yet.',
    chapter: (number: number) => fill('Ch. {number}', { number }),
    noSummary: '—',
  },
};
