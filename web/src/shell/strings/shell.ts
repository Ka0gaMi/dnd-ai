import { fill, plural } from './format';

/** The shell's own words; later packages add the top bar, dock and gallery here. */
export const shell = {
  appName: 'DnD AI',
  theme: {
    system: 'System',
    light: 'Light',
    dark: 'Dark',
  },
  windowTitle: (campaign: string) => fill('{campaign} · DnD AI', { campaign }),
  newItems: (count: number) => plural(count, { one: '{count} new item', other: '{count} new items' }),
};
