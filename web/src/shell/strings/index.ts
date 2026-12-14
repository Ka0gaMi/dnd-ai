import { shell } from './shell';

/** The English table: one entry per area, each from its own file. */
export const en = { shell };

/** The shape every language's table must match, so a second table is checked key for key. */
export type Strings = typeof en;

/** The words the window says. */
export const strings: Strings = en;

export { fill, plural } from './format';
export type { PluralForms, Slots } from './format';
