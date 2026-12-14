import { describe, expect, it } from 'vitest';
import { chooseDrawerOpen, chooseDrawerTab } from '../src/shell/drawer';
import { createPrefs, type PrefStorage } from '../src/shell/prefs';
import {
  buildHash,
  createRouter,
  pageKindOf,
  parseHash,
  SHELF,
  stageRoute,
  startRoute,
  trail,
  type Route,
  type RouterEnv,
} from '../src/shell/router';

/** A browser's history over hash addresses: push, replace, Back and Forward, firing popstate as a browser does. */
function fakeBrowser(start = '/', search = '') {
  const entries: Array<{ hash: string; state: unknown }> = [{ hash: start === '/' ? '' : start, state: null }];
  let index = 0;
  const listeners = new Map<string, Set<() => void>>();
  const fire = (type: string): void => listeners.get(type)?.forEach((listener) => listener());
  const hashOf = (url: string): string => (url.includes('#') ? url.slice(url.indexOf('#')) : '');
  const location = { hash: entries[0].hash, search, pathname: '/' };
  const env: RouterEnv = {
    location,
    history: {
      get state() {
        return entries[index].state;
      },
      pushState(state, _unused, url) {
        entries.splice(index + 1);
        entries.push({ hash: hashOf(url), state });
        index += 1;
        location.hash = entries[index].hash;
      },
      replaceState(state, _unused, url) {
        entries[index] = { hash: hashOf(url), state };
        location.hash = entries[index].hash;
        if (url.startsWith('/')) location.search = url.includes('?') ? url.slice(url.indexOf('?'), url.indexOf('#')) : '';
      },
      back() {
        if (index === 0) return;
        index -= 1;
        location.hash = entries[index].hash;
        fire('popstate');
      },
    },
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type)!.add(listener);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
  };
  return {
    env,
    location,
    get length() {
      return entries.length;
    },
    forward() {
      if (index === entries.length - 1) return;
      index += 1;
      location.hash = entries[index].hash;
      fire('popstate');
    },
  };
}

function memory(): PrefStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v), removeItem: (k) => void map.delete(k) };
}

describe('the router: addresses', () => {
  const table: Array<[string, Route]> = [
    ['#/', { name: 'shelf' }],
    ['#/new', { name: 'new' }],
    ['#/c/12/scene', { name: 'stage', campaign: 12, tab: 'scene' }],
    ['#/c/12/map', { name: 'stage', campaign: 12, tab: 'map' }],
    ['#/c/12/chronicle', { name: 'stage', campaign: 12, tab: 'chronicle' }],
    ['#/c/12/page/place/7', { name: 'page', campaign: 12, kind: 'place', id: 7 }],
    ['#/c/12/page/person/8', { name: 'page', campaign: 12, kind: 'person', id: 8 }],
    ['#/c/12/page/organisation/9', { name: 'page', campaign: 12, kind: 'organisation', id: 9 }],
    ['#/settings', { name: 'settings' }],
    ['#/gallery', { name: 'gallery' }],
  ];

  it.each(table)('parses %s and builds it back', (hash, route) => {
    expect(parseHash(hash)).toEqual(route);
    expect(buildHash(route)).toBe(hash);
  });

  it('reads an empty hash as the shelf', () => {
    expect(parseHash('')).toEqual(SHELF);
    expect(parseHash('#')).toEqual(SHELF);
  });

  it.each(['#/nowhere', '#/c/abc/scene', '#/c/0/scene', '#/c/12/house', '#/c/12/page/dragon/3', '#/c/12/page/place/x', 'c/12/scene', '#/gallery/x'])(
    'falls back to the shelf for the unknown address %s',
    (hash) => {
      expect(parseHash(hash)).toBeNull();
      expect(startRoute(hash, '', null)).toEqual(SHELF);
    },
  );

  it('opens /?campaign=12 on campaign 12, the harness way, and a remembered campaign as before', () => {
    expect(startRoute('', '?campaign=12', null)).toEqual(stageRoute(12, 'scene'));
    expect(startRoute('', '?campaign=12', 4)).toEqual(stageRoute(12, 'scene'));
    expect(startRoute('', '', 4)).toEqual(stageRoute(4, 'scene'));
    expect(startRoute('#/c/3/map', '?campaign=12', 4)).toEqual(stageRoute(3, 'map'));
    expect(startRoute('', '?campaign=nope', null)).toEqual(SHELF);
    expect(startRoute('#/gallery', '', 4)).toEqual({ name: 'gallery' });
  });

  it('names a codex kind as a page kind', () => {
    expect(['npc', 'place', 'faction', 'item'].map(pageKindOf)).toEqual(['person', 'place', 'organisation', 'entry']);
  });

  it('keeps a trail on every page', () => {
    expect(trail(SHELF, null).map((c) => c.label)).toEqual(['Campaigns']);
    expect(trail({ name: 'new' }, null).map((c) => c.label)).toEqual(['Campaigns', 'New story']);
    const scene = trail(stageRoute(12, 'map'), 'The Ashen Road');
    expect(scene.map((c) => c.label)).toEqual(['Campaigns', 'The Ashen Road', 'Map']);
    expect(scene.map((c) => c.route)).toEqual([SHELF, stageRoute(12), null]);
    expect(trail({ name: 'page', campaign: 12, kind: 'person', id: 3 }, 'X').map((c) => c.label)).toEqual(['Campaigns', 'X', 'Person']);
    expect(trail({ name: 'settings' }, 'X', 12).map((c) => c.label)).toEqual(['Campaigns', 'X', 'Settings']);
    expect(trail({ name: 'gallery' }, 'X', 12).map((c) => c.label)).toEqual(['Campaigns', 'Gallery']);
  });
});

describe('the router: history', () => {
  it('drops ?campaign= from the address on start, without adding an entry', () => {
    const browser = fakeBrowser('/', '?campaign=12');
    createRouter(browser.env, startRoute('', '?campaign=12', null), () => undefined);
    expect(browser.location.hash).toBe('#/c/12/scene');
    expect(browser.location.search).toBe('');
    expect(browser.length).toBe(1);
  });

  it('pushes a tab and a page, and Back and Forward walk them', () => {
    const browser = fakeBrowser();
    const heard: Route[] = [];
    const router = createRouter(browser.env, stageRoute(12), (route) => heard.push(route));
    router.go(stageRoute(12, 'map'));
    router.go({ name: 'page', campaign: 12, kind: 'place', id: 7 });
    expect(browser.length).toBe(3);
    expect(browser.location.hash).toBe('#/c/12/page/place/7');

    browser.env.history.back();
    expect(router.current).toEqual(stageRoute(12, 'map'));
    browser.env.history.back();
    expect(router.current).toEqual(stageRoute(12, 'scene'));
    browser.forward();
    expect(router.current).toEqual(stageRoute(12, 'map'));
    expect(heard.map(buildHash)).toEqual(['#/c/12/map', '#/c/12/page/place/7', '#/c/12/map', '#/c/12/scene', '#/c/12/map']);
  });

  it('pushes nothing for the tab already showing', () => {
    const browser = fakeBrowser();
    const router = createRouter(browser.env, stageRoute(12), () => undefined);
    router.go(stageRoute(12, 'scene'));
    expect(browser.length).toBe(1);
  });

  it('goes back within the window, or to the fallback when the window has no earlier entry', () => {
    const browser = fakeBrowser();
    const router = createRouter(browser.env, { name: 'new' }, () => undefined);
    router.back(SHELF);
    expect(router.current).toEqual(SHELF);
    expect(browser.length).toBe(1);
    router.go(stageRoute(5));
    router.go({ name: 'settings' });
    router.back(SHELF);
    expect(router.current).toEqual(stageRoute(5));
  });

  it('pushes nothing when the drawer changes tab or opens and folds', () => {
    const browser = fakeBrowser();
    const storage = memory();
    const prefs = createPrefs(() => storage);
    createRouter(browser.env, stageRoute(12), () => undefined);
    chooseDrawerTab(prefs, 'codex');
    chooseDrawerOpen(prefs, true);
    chooseDrawerOpen(prefs, false);
    expect(browser.length).toBe(1);
    expect(browser.location.hash).toBe('#/c/12/scene');
    expect(prefs.read('drawerTab')).toBe('codex');
    expect(prefs.read('drawer')).toBe('ribbons');
  });
});
