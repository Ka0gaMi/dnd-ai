/** The slice of Web Storage the window uses; tests hand in a plain object instead. */
export interface PrefStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

/** The prefix for every new key; the October keys outside it keep their names so no saved choice is lost. */
export const PREFIX = 'dnd-ai.';

export type Theme = 'system' | 'light' | 'dark';
export type GlossaryTab = 'campaign' | 'srd';
export type DrawerTab = 'sheet' | 'journal' | 'codex' | 'rules' | 'dice' | 'world';
/** "auto" follows the window's width; "open" and "ribbons" are the player's own choice. */
export type DrawerChoice = 'auto' | 'open' | 'ribbons';

interface Pref<T> {
  /** The name in storage. */
  name: string;
  fallback: T;
  parse(raw: string): T | undefined;
  /** Null removes the key. */
  serialize(value: T): string | null;
}

const pref = <T>(spec: Pref<T>): Pref<T> => spec;

const oneOf =
  <T extends string>(...options: T[]) =>
  (raw: string): T | undefined =>
    (options as string[]).includes(raw) ? (raw as T) : undefined;

const flag = (name: string, fallback: boolean): Pref<boolean> => ({
  name,
  fallback,
  parse: (raw) => (raw === 'true' ? true : raw === 'false' ? false : undefined),
  serialize: String,
});

/** Every choice the window remembers: only the player's own window state, never anything DM-only. */
export const PREFS = {
  theme: pref<Theme>({ name: `${PREFIX}theme`, fallback: 'system', parse: oneOf('system', 'light', 'dark'), serialize: String }),
  campaign: pref<number | null>({
    name: `${PREFIX}campaign`,
    fallback: null,
    parse: (raw) => {
      const id = Number(raw);
      return Number.isInteger(id) && id > 0 ? id : undefined;
    },
    serialize: (id) => (id === null ? null : String(id)),
  }),
  drawer: pref<DrawerChoice>({
    name: `${PREFIX}drawer`,
    fallback: 'auto',
    parse: oneOf('auto', 'open', 'ribbons'),
    serialize: String,
  }),
  drawerTab: pref<DrawerTab>({
    name: `${PREFIX}drawer-tab`,
    fallback: 'sheet',
    parse: oneOf('sheet', 'journal', 'codex', 'rules', 'dice', 'world'),
    serialize: String,
  }),
  /** The fight whose end-turn nudge the player turned off; a new fight asks again. */
  nudgeOffFor: pref<number | null>({
    name: `${PREFIX}nudge-off-for`,
    fallback: null,
    parse: (raw) => {
      const id = Number(raw);
      return Number.isInteger(id) && id > 0 ? id : undefined;
    },
    serialize: (id) => (id === null ? null : String(id)),
  }),
  /** The tutorial tips this player has already been shown, so each arrives once. */
  tipsSeen: pref<string[]>({
    name: `${PREFIX}tips-seen`,
    fallback: [],
    parse: (raw) => raw.split(',').filter((id) => /^[a-z]+$/.test(id)),
    serialize: (ids) => (ids.length === 0 ? null : ids.join(',')),
  }),
  /** "No more tips": every tutorial tip is off. */
  tipsOff: flag(`${PREFIX}tips-off`, false),
  rhythmDismissed: flag('dndai.picker.rhythm_dismissed', false),
  diceExpanded: flag('dndai.dice.expanded', false),
  fightExpanded: flag('dndai.fight.expanded', false),
  glossaryOpen: flag('dndai.glossary.open', true),
  glossaryTab: pref<GlossaryTab | null>({
    name: 'dndai.glossary.tab',
    fallback: null,
    parse: oneOf('campaign', 'srd'),
    serialize: (tab) => tab,
  }),
};

export type PrefKey = keyof typeof PREFS;
export type PrefValue<K extends PrefKey> = (typeof PREFS)[K]['fallback'];

/** The browser's storage, or null where there is none or touching it throws. */
function browserStorage(): PrefStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/** Typed reads and writes over one storage; every call swallows a missing or throwing storage. */
export function createPrefs(storage: () => PrefStorage | null = browserStorage) {
  function rawGet(name: string): string | null {
    try {
      return storage()?.getItem(name) ?? null;
    } catch {
      return null;
    }
  }

  function rawSet(name: string, value: string | null): void {
    try {
      const store = storage();
      if (value !== null) store?.setItem(name, value);
      else store?.removeItem?.(name);
    } catch {
      // Private mode, a full quota or blocked storage: the choice holds for this page only.
    }
  }

  return {
    read<K extends PrefKey>(key: K): PrefValue<K> {
      const pref = PREFS[key] as Pref<PrefValue<K>>;
      const raw = rawGet(pref.name);
      const parsed = raw === null ? undefined : pref.parse(raw);
      return parsed === undefined ? pref.fallback : parsed;
    },
    write<K extends PrefKey>(key: K, value: PrefValue<K>): void {
      const pref = PREFS[key] as Pref<PrefValue<K>>;
      rawSet(pref.name, pref.serialize(value));
    },
    /** A raw store for per-campaign keys (the story folds), or null where there is no storage. */
    keyed(): Pick<PrefStorage, 'getItem' | 'setItem'> | null {
      try {
        if (storage() === null) return null;
      } catch {
        return null;
      }
      return { getItem: rawGet, setItem: rawSet };
    },
  };
}

/** The window's preferences, over the browser's storage. */
export const prefs = createPrefs();
