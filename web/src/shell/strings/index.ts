import { battle } from './battle';
import { campaigns } from './campaigns';
import { card } from './card';
import { character } from './character';
import { decision } from './decision';
import { desk } from './desk';
import { entity } from './entity';
import { fightCards } from './fightCards';
import { gallery } from './gallery';
import { journal } from './journal';
import { levelUp } from './levelUp';
import { newStory } from './newStory';
import { picker } from './picker';
import { playProfile } from './playProfile';
import { region } from './region';
import { roll } from './roll';
import { settings } from './settings';
import { shell } from './shell';
import { skirmish } from './skirmish';
import { story } from './story';
import { topBar } from './topBar';

/** The English table: one entry per area, each from its own file. */
export const en = { shell, desk, topBar, battle, campaigns, card, character, decision, entity, fightCards, gallery, journal, levelUp, newStory, picker, playProfile, region, roll, settings, skirmish, story };

/** The shape every language's table must match, so a second table is checked key for key. */
export type Strings = typeof en;

/** The words the window says. */
export const strings: Strings = en;

export { fill, plural } from './format';
export type { PluralForms, Slots } from './format';
