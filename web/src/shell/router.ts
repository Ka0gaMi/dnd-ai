import { strings } from './strings';

export type StageTab = 'scene' | 'map' | 'chronicle';
export const STAGE_TABS: readonly StageTab[] = ['scene', 'map', 'chronicle'];

/** A page's kind: the three spine pages, and "entry" for a codex entry that has no spine page yet. */
export type PageKind = 'place' | 'person' | 'organisation' | 'entry';
export const PAGE_KINDS: readonly PageKind[] = ['place', 'person', 'organisation', 'entry'];

export type Route =
  | { name: 'shelf' }
  | { name: 'new' }
  | { name: 'settings' }
  | { name: 'gallery' }
  | { name: 'skirmish' }
  | { name: 'stage'; campaign: number; tab: StageTab }
  | { name: 'page'; campaign: number; kind: PageKind; id: number };

export const SHELF: Route = { name: 'shelf' };

export const stageRoute = (campaign: number, tab: StageTab = 'scene'): Route => ({ name: 'stage', campaign, tab });

/** The campaign a route belongs to, or null for the shelf, the wizard, the settings page, the gallery and the skirmish page. */
export function routeCampaign(route: Route): number | null {
  return route.name === 'stage' || route.name === 'page' ? route.campaign : null;
}

const positiveId = (raw: string | undefined): number | null => {
  if (raw === undefined || !/^\d+$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
};

/** Reads a hash ("#/c/12/map") as a route; anything unknown is null. */
export function parseHash(hash: string): Route | null {
  const path = hash.replace(/^#/, '');
  const parts = path.split('/').filter((part) => part !== '');
  if (!path.startsWith('/') && path !== '') return null;
  if (parts.length === 0) return SHELF;
  if (parts.length === 1 && parts[0] === 'new') return { name: 'new' };
  if (parts.length === 1 && parts[0] === 'settings') return { name: 'settings' };
  if (parts.length === 1 && parts[0] === 'gallery') return { name: 'gallery' };
  if (parts.length === 1 && parts[0] === 'skirmish') return { name: 'skirmish' };
  if (parts[0] !== 'c') return null;
  const campaign = positiveId(parts[1]);
  if (campaign === null) return null;
  if (parts.length === 3 && (STAGE_TABS as string[]).includes(parts[2])) {
    return stageRoute(campaign, parts[2] as StageTab);
  }
  if (parts.length === 5 && parts[2] === 'page' && (PAGE_KINDS as string[]).includes(parts[3])) {
    const id = positiveId(parts[4]);
    if (id !== null) return { name: 'page', campaign, kind: parts[3] as PageKind, id };
  }
  return null;
}

/** The hash for a route, "#" included. */
export function buildHash(route: Route): string {
  switch (route.name) {
    case 'shelf':
      return '#/';
    case 'new':
      return '#/new';
    case 'settings':
      return '#/settings';
    case 'gallery':
      return '#/gallery';
    case 'skirmish':
      return '#/skirmish';
    case 'stage':
      return `#/c/${route.campaign}/${route.tab}`;
    case 'page':
      return `#/c/${route.campaign}/page/${route.kind}/${route.id}`;
  }
}

/** Where the window opens: a real hash wins, then `?campaign=<id>` (the playtest harness), then the remembered campaign. */
export function startRoute(hash: string, search: string, remembered: number | null): Route {
  const parsed = parseHash(hash);
  if (parsed !== null && parsed.name !== 'shelf') return parsed;
  const fromQuery = positiveId(new URLSearchParams(search).get('campaign') ?? undefined);
  if (fromQuery !== null) return stageRoute(fromQuery);
  if (remembered !== null) return stageRoute(remembered);
  return SHELF;
}

/** The codex's kinds as page kinds: a person, a place or an organisation, else a plain entry. */
export function pageKindOf(entityKind: string): PageKind {
  if (entityKind === 'npc') return 'person';
  if (entityKind === 'place') return 'place';
  if (entityKind === 'faction') return 'organisation';
  return 'entry';
}

export interface Crumb {
  label: string;
  /** Null for the crumb the player is on. */
  route: Route | null;
}

/** The trail shown on every page: the shelf, the campaign, then where the player is. */
export function trail(route: Route, campaignName: string | null, settingsCampaign: number | null = null): Crumb[] {
  const words = strings.desk.trail;
  const shelf: Crumb = { label: words.shelf, route: SHELF };
  const campaign = (id: number): Crumb => ({ label: campaignName ?? words.campaign, route: stageRoute(id) });
  switch (route.name) {
    case 'shelf':
      return [{ label: words.shelf, route: null }];
    case 'new':
      return [shelf, { label: words.newStory, route: null }];
    case 'settings':
      return settingsCampaign === null
        ? [shelf, { label: words.settings, route: null }]
        : [shelf, campaign(settingsCampaign), { label: words.settings, route: null }];
    case 'gallery':
      return [shelf, { label: words.gallery, route: null }];
    case 'skirmish':
      return [shelf, { label: strings.skirmish.trail, route: null }];
    case 'stage':
      return [shelf, campaign(route.campaign), { label: strings.desk.tabs[route.tab], route: null }];
    case 'page':
      return [shelf, campaign(route.campaign), { label: words.page[route.kind], route: null }];
  }
}

/** The route names a campaign the shelf does not hold (`held` lists the live ones), so the window shows the shelf instead. */
export function campaignMissing(route: Route, held: readonly number[]): boolean {
  const id = routeCampaign(route);
  return id !== null && !held.includes(id);
}

/** The slice of `window` the router needs; tests hand in a fake. */
export interface RouterEnv {
  location: { hash: string; search: string; pathname: string };
  history: {
    readonly state: unknown;
    pushState(data: unknown, unused: string, url: string): void;
    replaceState(data: unknown, unused: string, url: string): void;
    back(): void;
  };
  addEventListener(type: 'popstate' | 'hashchange', listener: () => void): void;
  removeEventListener(type: 'popstate' | 'hashchange', listener: () => void): void;
}

export interface Router {
  readonly current: Route;
  /** Pushes a history entry, so Back returns; going where the player already is does nothing. */
  go(route: Route): void;
  /** Swaps the current entry without adding one. */
  replace(route: Route): void;
  /** Back within the window, or `fallback` when this window has no earlier entry of its own. */
  back(fallback: Route): void;
  stop(): void;
}

/** A hash router over the browser's own history; `onchange` hears every move, Back and Forward included. */
export function createRouter(env: RouterEnv, start: Route, onchange: (route: Route) => void): Router {
  let current = start;
  const storedDepth = (): number => {
    const stored = (env.history.state as { dndDepth?: unknown } | null)?.dndDepth;
    return typeof stored === 'number' ? stored : 0;
  };
  /** How many entries this window pushed below the current one; each entry carries its own, so a reload keeps it. */
  let depth = storedDepth();
  const entry = (): { dndDepth: number } => ({ dndDepth: depth });
  // The start route replaces the address, dropping ?campaign= so a later visit to it reloads.
  env.history.replaceState(entry(), '', `${env.location.pathname}${buildHash(start)}`);

  const listen = (): void => {
    const next = parseHash(env.location.hash);
    depth = storedDepth();
    // A mistyped address keeps the route on show and puts its address back.
    if (next === null) {
      env.history.replaceState(entry(), '', buildHash(current));
      return;
    }
    if (buildHash(next) === buildHash(current)) return;
    current = next;
    onchange(next);
  };
  env.addEventListener('popstate', listen);
  env.addEventListener('hashchange', listen);

  return {
    get current() {
      return current;
    },
    go(route) {
      if (buildHash(route) === buildHash(current)) return;
      depth += 1;
      env.history.pushState(entry(), '', buildHash(route));
      current = route;
      onchange(route);
    },
    replace(route) {
      env.history.replaceState(entry(), '', buildHash(route));
      current = route;
      onchange(route);
    },
    back(fallback) {
      if (depth > 0) env.history.back();
      else this.replace(fallback);
    },
    stop() {
      env.removeEventListener('popstate', listen);
      env.removeEventListener('hashchange', listen);
    },
  };
}
