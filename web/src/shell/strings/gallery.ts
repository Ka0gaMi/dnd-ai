import { fill, plural } from './format';

/** The gallery's own words: its head, its groups and the labels on each entry. Fixture content lives in the fixtures. */
export const gallery = {
  title: 'Gallery',
  intro: 'Every card and component of the window, drawn on fixture data: a normal entry beside its stress entries.',
  open: 'Open the component gallery',
  openNote: 'A building tool: every surface on sample data, with no server.',
  leave: 'Leave the gallery',
  reset: 'Reset every entry',
  index: 'Groups',
  count: (count: number) => plural(count, { one: '{count} component', other: '{count} components' }),
  groups: {
    stage: { title: 'Stages', line: 'Where the player acts: one at a time.' },
    page: { title: 'Pages', line: 'What the player reads and browses.' },
    card: { title: 'Cards', line: 'What needs an answer, and the dialogs that ask for one.' },
    lens: { title: 'Maps and lenses', line: 'Maps, and the readings spread over them.' },
    line: { title: 'Lines', line: 'Short readings always in view.' },
    part: { title: 'Parts', line: 'Small pieces the surfaces above are built from.' },
    shell: { title: 'The shell', line: 'The desk itself: the frame every surface sits in.' },
  },
  variants: {
    normal: 'Normal',
    long: 'Stress: long',
    empty: 'Stress: empty',
    narrow: 'Stress: narrow',
    folded: 'Stress: folded',
  },
  exempt: 'Not shown alone',
  overlay: {
    note: 'Opens over the page, as it does at the table.',
    open: 'Open',
  },
  notInFixtures: 'Not in the gallery’s fixtures.',
  file: (file: string) => fill('src/{file}', { file }),
};
