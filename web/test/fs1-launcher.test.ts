// FS1a package 10: the skirmish launcher. Request bodies, the foe list, the difficulty word, the fight record,
// the characters route failing, the #/skirmish route, the "m" key in a window-run fight and the top bar, with no page.
import { render } from 'svelte/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import appSource from '../src/App.svelte?raw';
import pickerSource from '../src/components/CampaignPicker.svelte?raw';
import Skirmish from '../src/components/Skirmish.svelte';
import { abandoned, defeat, ownCharacters, SCENARIOS, skirmishEmpty, skirmishList, victory } from '../src/gallery/fixtures/skirmish';
import { answer } from '../src/gallery/standin';
import {
  addFoe,
  campaignGone,
  changeCount,
  crText,
  DifficultyGauge,
  difficultyBody,
  freshForm,
  isSkirmishSave,
  launchBody,
  launchSkirmish,
  loadOwnCharacters,
  loadSkirmishIds,
  orderScenarios,
  ownCharacterOffered,
  rematchSkirmish,
  recordWords,
  removeFoe,
  sceneSwapKey,
  skirmishTrail,
  type Difficulty,
  type DifficultyBody,
  type FoePick,
  type ScenarioItem,
  type SetupForm,
  type ShownDifficulty,
} from '../src/lib/skirmish';
import type { Snapshot } from '../src/lib/types';
import { noSceneLine } from '../src/shell/TopBar.svelte';
import { buildHash, createRouter, parseHash, SHELF, stageRoute, startRoute, trail, type Route, type RouterEnv } from '../src/shell/router';
import { strings } from '../src/shell/strings';

const byId = (id: string): ScenarioItem => SCENARIOS.find((s) => s.id === id)!;
const LIMITS = { per_entry: 8, total: 12, entries: 6 };

/** Records every fetch and answers each with `reply`. */
function recordFetch(reply: (url: string, init?: RequestInit) => Response = () => new Response('{}', { status: 201 })) {
  const calls: Array<{ url: string; method: string; body: unknown }> = [];
  const spy = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return Promise.resolve(reply(url, init));
  });
  globalThis.fetch = spy as typeof fetch;
  return { calls, spy };
}

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  vi.useRealTimers();
});

describe('the launch and rematch requests', () => {
  it('sends a plain launch as the scenario alone', async () => {
    const { calls } = recordFetch();
    await launchSkirmish(launchBody(freshForm(byId('tutorial'))));
    expect(calls).toEqual([{ url: '/api/skirmishes', method: 'POST', body: { scenario: 'tutorial' } }]);
  });

  it('sends the practice yard with its class and level, and no options for any other scenario', () => {
    const form: SetupForm = { ...freshForm(byId('practice')), practice: { class: 'Wizard', level: 9 } };
    expect(launchBody(form)).toEqual({ scenario: 'practice', options: { class: 'Wizard', level: 9 } });
    expect(launchBody(freshForm(byId('practice')))).toEqual({ scenario: 'practice', options: { class: 'Fighter', level: 5 } });
    expect(launchBody({ ...freshForm(byId('ambush')), practice: { class: 'Wizard', level: 9 } })).toEqual({ scenario: 'ambush' });
  });

  it("sends the player's own foes and map size", () => {
    const form: SetupForm = { ...freshForm(byId('ambush')), foes: [{ creature: 'Troll', count: 2 }, { creature: 'Skeleton', count: 3 }], size: 'large' };
    expect(launchBody(form)).toEqual({ scenario: 'ambush', foes: [{ creature: 'Troll', count: 2 }, { creature: 'Skeleton', count: 3 }], size: 'large' });
  });

  it("sends the player's own character with the chosen companions, and no practice options beside it", () => {
    const form: SetupForm = { ...freshForm(byId('practice')), partyFrom: { character_id: 501, companion_ids: [502] } };
    expect(launchBody(form)).toEqual({ scenario: 'practice', party_from: { character_id: 501, companion_ids: [502] } });
    const alone: SetupForm = { ...freshForm(byId('crypt')), partyFrom: { character_id: 511, companion_ids: [] } };
    expect(launchBody(alone)).toEqual({ scenario: 'crypt', party_from: { character_id: 511, companion_ids: [] } });
  });

  it('asks for a rematch on the same battlefield and on a new one', async () => {
    const { calls } = recordFetch();
    await rematchSkirmish(4, 'same');
    await rematchSkirmish(4, 'new');
    expect(calls).toEqual([
      { url: '/api/skirmishes/4/rematch', method: 'POST', body: { seed: 'same' } },
      { url: '/api/skirmishes/4/rematch', method: 'POST', body: { seed: 'new' } },
    ]);
  });

  it("shows a refusal in the server's own words", async () => {
    recordFetch(() => new Response(JSON.stringify({ error: 'These foes do not fit on the map.' }), { status: 400 }));
    await expect(launchSkirmish({ scenario: 'tutorial' })).rejects.toThrow('These foes do not fit on the map.');
  });

  it('puts the tutorial first, marked as the place to start', () => {
    const shuffled = [byId('ambush'), byId('practice'), byId('tutorial')];
    expect(orderScenarios(shuffled).map((s) => s.id)).toEqual(['tutorial', 'ambush', 'practice']);
    const { body } = render(Skirmish, { props: { onopen: () => undefined, initial: skirmishList, characters: ownCharacters } });
    expect(body.indexOf(strings.skirmish.pick.startHere)).toBeGreaterThan(body.indexOf('First Blood'));
    expect(body.indexOf(strings.skirmish.pick.startHere)).toBeLessThan(body.indexOf('Ambush on the Road'));
  });
});

describe('the foe list', () => {
  beforeEach(() => {
    recordFetch();
  });

  it('adds a creature, adds one more of it, changes its count and removes it', () => {
    let foes: FoePick[] = [];
    const add = addFoe(foes, 'Troll', LIMITS);
    expect(add).toEqual({ ok: true, foes: [{ creature: 'Troll', count: 1 }] });
    foes = add.ok ? add.foes : foes;
    const again = addFoe(foes, 'Troll', LIMITS);
    expect(again).toEqual({ ok: true, foes: [{ creature: 'Troll', count: 2 }] });
    foes = again.ok ? again.foes : foes;
    const set = changeCount(foes, 'Troll', 5, LIMITS);
    expect(set).toEqual({ ok: true, foes: [{ creature: 'Troll', count: 5 }] });
    expect(removeFoe(set.ok ? set.foes : foes, 'Troll')).toEqual([]);
  });

  it('refuses each limit in the page, in words, before any call is made', () => {
    const { spy } = recordFetch();
    const six: FoePick[] = ['A', 'B', 'C', 'D', 'E', 'F'].map((creature) => ({ creature, count: 1 }));
    expect(addFoe(six, 'G', LIMITS)).toEqual({ ok: false, why: 'Pick at most 6 different creatures; remove one first.' });
    const twelve: FoePick[] = [{ creature: 'Troll', count: 8 }, { creature: 'Skeleton', count: 4 }];
    expect(addFoe(twelve, 'Ghoul', LIMITS)).toEqual({ ok: false, why: 'A skirmish holds at most 12 foes in all; lower a count first.' });
    expect(addFoe(twelve, 'Skeleton', LIMITS)).toEqual({ ok: false, why: 'A skirmish holds at most 12 foes in all; lower a count first.' });
    expect(changeCount([{ creature: 'Troll', count: 8 }], 'Troll', 9, LIMITS)).toEqual({ ok: false, why: 'Pick at most 8 of Troll.' });
    expect(changeCount([{ creature: 'Troll', count: 1 }], 'Troll', 0, LIMITS)).toEqual({ ok: false, why: 'Keep at least one Troll, or remove it.' });
    expect(spy).not.toHaveBeenCalled();
  });

  it('writes challenge ratings as the rulebook does', () => {
    expect([0.125, 0.25, 0.5, 1, 9].map(crText)).toEqual(['1/8', '1/4', '1/2', '1', '9']);
  });
});

describe('the difficulty word', () => {
  /** A difficulty route whose answers the test hands back one by one, in any order. */
  function pendingAsk() {
    const asked: Array<{ body: DifficultyBody; resolve: (word: Difficulty) => void }> = [];
    const ask = (body: DifficultyBody) => new Promise<Difficulty>((resolve) => asked.push({ body, resolve }));
    return { asked, ask };
  }

  it('shows the listed word while nothing differs from the scenario, and asks nothing', () => {
    const shown: ShownDifficulty[] = [];
    const { asked, ask } = pendingAsk();
    const gauge = new DifficultyGauge((next) => shown.push(next), ask, 300);
    gauge.update(freshForm(byId('crypt')));
    expect(shown).toEqual([{ word: 'High', checking: false }]);
    expect(asked).toEqual([]);
    expect(difficultyBody(freshForm(byId('practice')))).toBeNull();
  });

  it('asks once after a short rest however fast the list changes', () => {
    vi.useFakeTimers();
    const { asked, ask } = pendingAsk();
    const gauge = new DifficultyGauge(() => undefined, ask, 300);
    const base = freshForm(byId('ambush'));
    gauge.update({ ...base, foes: [{ creature: 'Troll', count: 1 }] });
    vi.advanceTimersByTime(100);
    gauge.update({ ...base, foes: [{ creature: 'Troll', count: 2 }] });
    vi.advanceTimersByTime(100);
    gauge.update({ ...base, foes: [{ creature: 'Troll', count: 3 }] });
    vi.advanceTimersByTime(299);
    expect(asked).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(asked.map((a) => a.body)).toEqual([{ scenario: 'ambush', foes: [{ creature: 'Troll', count: 3 }] }]);
  });

  it('drops an answer to an older list', async () => {
    vi.useFakeTimers();
    const shown: ShownDifficulty[] = [];
    const { asked, ask } = pendingAsk();
    const gauge = new DifficultyGauge((next) => shown.push(next), ask, 300);
    const base = freshForm(byId('ambush'));
    gauge.update({ ...base, foes: [{ creature: 'Troll', count: 1 }] });
    vi.advanceTimersByTime(300);
    gauge.update({ ...base, foes: [{ creature: 'Troll', count: 6 }] });
    vi.advanceTimersByTime(300);
    expect(asked).toHaveLength(2);
    asked[1]!.resolve('Beyond High');
    asked[0]!.resolve('Moderate');
    await vi.runAllTimersAsync();
    expect(shown.at(-1)).toEqual({ word: 'Beyond High', checking: false });
    expect(shown.some((s) => s.word === 'Moderate')).toBe(false);
  });

  it('asks about the practice yard with its class and level, and never about the own character', () => {
    const form: SetupForm = { ...freshForm(byId('practice')), practice: { class: 'Rogue', level: 3 } };
    expect(difficultyBody(form)).toEqual({ scenario: 'practice', options: { class: 'Rogue', level: 3 } });
    expect(difficultyBody({ ...form, partyFrom: { character_id: 501, companion_ids: [] } })).toBeNull();
  });
});

describe('the fight record in words', () => {
  it('tells a victory', () => {
    const words = recordWords(victory);
    expect(words.outcome).toBe('Victory');
    expect(words.rounds).toBe('3 rounds');
    expect(words.biggest).toBe('Biggest hit: Bram on Giant Rat 1, 9 damage');
    expect(words.dropped).toBe('Dropped: Giant Rat 1, Giant Rat 2');
    expect(words.sides.map((side) => [side.label, side.rows.map((c) => [c.name, c.damage_dealt, c.damage_taken])])).toEqual([
      ['Your side', [['Bram', 17, 4]]],
      ['Foes', [['Giant Rat 1', 4, 9], ['Giant Rat 2', 0, 8]]],
    ]);
    expect(words.healing).toBe(false);
  });

  it('tells a defeat, with the healing column', () => {
    const words = recordWords(defeat);
    expect(words.outcome).toBe('Defeat');
    expect(words.biggest).toBe('Biggest hit: Goblin Boss on Bram, 12 damage');
    expect(words.dropped).toBe('Dropped: Goblin Warrior 1, Sister Elowen, Bram');
    expect(words.healing).toBe(true);
  });

  it('tells an abandoned fight, with no hit and no one dropped', () => {
    const words = recordWords(abandoned);
    expect(words.outcome).toBe('Left before the end');
    expect(words.rounds).toBe('1 round');
    expect(words.biggest).toBe('No one landed a hit.');
    expect(words.dropped).toBe('No one dropped.');
  });
});

describe("when the characters route fails", () => {
  it('hides "Bring my own character" and keeps the rest', async () => {
    recordFetch(() => new Response('{}', { status: 404 }));
    const characters = await loadOwnCharacters();
    expect(characters).toBeNull();
    expect(ownCharacterOffered(characters)).toBe(false);
    expect(await loadOwnCharacters(() => Promise.reject(new Error('offline')))).toBeNull();
    expect(ownCharacterOffered([])).toBe(false);
    expect(ownCharacterOffered(ownCharacters)).toBe(true);
    expect(launchBody(freshForm(byId('tutorial')))).toEqual({ scenario: 'tutorial' });

    const hidden = render(Skirmish, { props: { onopen: () => undefined, initial: skirmishList, characters: null } }).body;
    expect(hidden).not.toContain(strings.skirmish.party.heading);
    expect(hidden).toContain(strings.skirmish.foes.heading);
    expect(hidden).toContain(strings.skirmish.setup.start);
    const shown = render(Skirmish, { props: { onopen: () => undefined, initial: skirmishList, characters: ownCharacters } }).body;
    expect(shown).toContain(strings.skirmish.party.heading);
  });

  it('says what a skirmish is when none is saved, and points at the tutorial', () => {
    const { body } = render(Skirmish, { props: { onopen: () => undefined, initial: skirmishEmpty, characters: null } });
    expect(body).toContain(strings.skirmish.shelf.empty);
    expect(strings.skirmish.shelf.empty).toMatch(/tutorial/);
  });
});

/** A browser's history over hash addresses, just enough for push, replace and Back. */
function fakeBrowser() {
  const entries: Array<{ hash: string; state: unknown }> = [{ hash: '', state: null }];
  let index = 0;
  const listeners = new Set<() => void>();
  const location = { hash: '', search: '', pathname: '/' };
  const hashOf = (url: string): string => url.slice(url.indexOf('#'));
  const env: RouterEnv = {
    location,
    history: {
      get state() {
        return entries[index]!.state;
      },
      pushState(state, _unused, url) {
        entries.splice(index + 1);
        entries.push({ hash: hashOf(url), state });
        index += 1;
        location.hash = hashOf(url);
      },
      replaceState(state, _unused, url) {
        entries[index] = { hash: hashOf(url), state };
        location.hash = hashOf(url);
      },
      back() {
        if (index === 0) return;
        index -= 1;
        location.hash = entries[index]!.hash;
        listeners.forEach((listener) => listener());
      },
    },
    addEventListener: (_type, listener) => void listeners.add(listener),
    removeEventListener: (_type, listener) => void listeners.delete(listener),
  };
  return { env, location, length: () => entries.length };
}

describe('the #/skirmish route', () => {
  const SKIRMISH: Route = { name: 'skirmish' };

  it('parses and builds its address, and opens on it rather than a remembered campaign', () => {
    expect(parseHash('#/skirmish')).toEqual(SKIRMISH);
    expect(buildHash(SKIRMISH)).toBe('#/skirmish');
    expect(parseHash('#/skirmish/3')).toBeNull();
    expect(startRoute('#/skirmish', '', 4)).toEqual(SKIRMISH);
  });

  it('keeps a trail back to the shelf', () => {
    const crumbs = trail(SKIRMISH, 'The Ashen Road', 12);
    expect(crumbs.map((c) => c.label)).toEqual(['Campaigns', 'Skirmishes']);
    expect(crumbs.map((c) => c.route)).toEqual([SHELF, null]);
  });

  it('walks back from a launched fight to the page and on to the shelf', () => {
    const browser = fakeBrowser();
    const router = createRouter(browser.env, SHELF, () => undefined);
    router.go(SKIRMISH);
    router.go(stageRoute(31));
    expect(browser.location.hash).toBe('#/c/31/scene');
    router.back(SHELF);
    expect(router.current).toEqual(SKIRMISH);
    router.back(SHELF);
    expect(router.current).toEqual(SHELF);
  });

  it('falls back to the shelf by replace when the page was opened by its address', () => {
    const browser = fakeBrowser();
    const router = createRouter(browser.env, SKIRMISH, () => undefined);
    router.back(SHELF);
    expect(router.current).toEqual(SHELF);
    expect(browser.length()).toBe(1);
  });

  it('is mounted by the window and reached from the shelf beside a new story', () => {
    expect(appSource).toContain("{:else if route.name === 'skirmish'}");
    expect(appSource).toContain("onskirmish={() => router.go({ name: 'skirmish' })}");
    expect(appSource).toContain('<Skirmish onopen={(id) => router.go(stageRoute(id))} />');
    expect(pickerSource).toMatch(/onclick=\{onnew\}[\s\S]*onclick=\{onskirmish\}/);
  });
});

describe('the "m" key', () => {
  const fight = (status: string, driver?: 'chat' | 'window') => ({ encounter: { status, ...(driver ? { driver } : {}) } });

  it('swaps Battle and Story in a chat-run fight, not in a window-run one, and never outside a fight', () => {
    expect(sceneSwapKey(fight('active', 'chat'))).toBe(true);
    expect(sceneSwapKey(fight('active'))).toBe(true);
    expect(sceneSwapKey(fight('active', 'window'))).toBe(false);
    expect(sceneSwapKey(fight('ended', 'chat'))).toBe(false);
    expect(sceneSwapKey(null)).toBe(false);
    expect(sceneSwapKey(undefined)).toBe(false);
  });

  it('is the rule the window binds the key and shows its hint by', () => {
    expect(appSource).toContain("event.key === 'm' && swapKey");
    expect(appSource).toContain('{#if swapKey}<span class="kbd">{strings.desk.fight.key}</span>{/if}');
  });
});

describe('the top bar of a skirmish save', () => {
  const named = (name: string) => ({ campaign: { name } }) as Snapshot;

  it('says a skirmish is one fight, and leaves a story as it was', () => {
    expect(isSkirmishSave('Skirmish: Veterans of the Long War')).toBe(true);
    expect(isSkirmishSave('The Ashen Road')).toBe(false);
    expect(noSceneLine(named('Skirmish: First Blood'))).toBe('One fight, no story to follow');
    expect(noSceneLine(named('The Ashen Road'))).toBe('No scene yet');
    expect(noSceneLine(null)).toBe('No scene yet');
  });
});

describe("the gallery's skirmish answers", () => {
  it('answers every skirmish route from fixtures', () => {
    expect(answer('GET', '/api/skirmishes')?.body).toEqual(skirmishList);
    expect(answer('GET', '/api/skirmishes/bestiary?q=gob')?.body).toEqual({
      creatures: expect.arrayContaining([expect.objectContaining({ name: 'Goblin Boss' })]),
    });
    expect(answer('GET', '/api/skirmishes/characters')?.body).toEqual({ characters: ownCharacters });
    expect(answer('POST', '/api/skirmishes/difficulty')?.body).toEqual({ difficulty: 'Moderate' });
    expect(answer('POST', '/api/skirmishes')?.status).toBe(201);
    expect(answer('POST', '/api/skirmishes/1/rematch')?.status).toBe(201);
    expect(answer('POST', '/api/skirmishes/4/abandon')?.status).toBe(200);
    expect(answer('POST', '/api/skirmishes/999/abandon')?.status).toBe(404);
  });
});

describe('a skirmish save stays open when the stories list leaves it out', () => {
  const STORY = 3;
  const SAVE = 31;

  it('knows a story, a save listed among the stories, and a save listed only among the skirmishes', () => {
    expect(campaignGone(STORY, [STORY], [SAVE])).toBe(false);
    expect(campaignGone(SAVE, [STORY, SAVE], [SAVE])).toBe(false);
    expect(campaignGone(SAVE, [STORY], [SAVE])).toBe(false);
    expect(campaignGone(SAVE, [STORY, SAVE], [])).toBe(false);
  });

  it('sends a campaign in neither list back to the shelf, and decides nothing with no campaign open', () => {
    expect(campaignGone(99, [STORY], [SAVE])).toBe(true);
    expect(campaignGone(null, [], [])).toBe(false);
  });

  it('waits for the skirmish list before throwing out an id the stories do not hold, so a launched fight never flashes back', () => {
    expect(campaignGone(SAVE, [STORY], 'loading')).toBe(false);
    expect(campaignGone(STORY, [STORY], 'loading')).toBe(false);
  });

  it('lets the stories decide alone when the skirmish route fails', async () => {
    recordFetch(() => new Response('{}', { status: 404 }));
    const ids = await loadSkirmishIds();
    expect(ids).toBe('failed');
    expect(campaignGone(STORY, [STORY], ids)).toBe(false);
    expect(campaignGone(SAVE, [STORY, SAVE], ids)).toBe(false);
    expect(campaignGone(99, [STORY], ids)).toBe(true);
    expect(await loadSkirmishIds(() => Promise.resolve(skirmishList))).toEqual(skirmishList.skirmishes.map((item) => item.campaign_id));
  });

  it('is the rule the window keeps or drops an open campaign by', () => {
    expect(appSource).toContain('Promise.all([getCampaigns(), loadSkirmishIds()])');
    expect(appSource).toContain('campaignGone(routeCampaign(router.current), held, skirmishes)');
  });
});

describe('the trail inside a skirmish save', () => {
  it('passes the skirmish page on the way back, and leaves a story as it was', () => {
    const save = skirmishTrail(trail(stageRoute(31, 'map'), 'Skirmish: First Blood'), 'Skirmish: First Blood');
    expect(save.map((c) => c.label)).toEqual(['Campaigns', 'Skirmishes', 'Skirmish: First Blood', 'Map']);
    expect(save.map((c) => c.route)).toEqual([SHELF, { name: 'skirmish' }, stageRoute(31), null]);
    const story = trail(stageRoute(12), 'The Ashen Road');
    expect(skirmishTrail(story, 'The Ashen Road')).toEqual(story);
    const page = trail({ name: 'page', campaign: 31, kind: 'person', id: 2 }, 'Skirmish: First Blood');
    expect(skirmishTrail(page, 'Skirmish: First Blood').map((c) => c.label)).toEqual(['Campaigns', 'Skirmishes', 'Skirmish: First Blood', 'Person']);
    expect(skirmishTrail(trail(SHELF, null), null)).toEqual(trail(SHELF, null));
    expect(appSource).toContain('skirmishTrail(trail(route,');
  });
});
