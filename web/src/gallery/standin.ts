// The gallery's request stand-in: while the gallery is open, every /api/ request is answered from the fixtures.
// Nothing under /api/ reaches the network; any other address goes to the real fetch untouched.
import { decisionTitle } from '../lib/decisions.svelte';
import type { OptionDetail } from '../lib/progression';
import type { RollResult } from '../lib/types';
import { strings } from '../shell/strings';
import { leavingReach, sixOptions } from './fixtures/cards';
import { javelinAim, retreatPreview, stepPreview } from './fixtures/fight';
import { bestiary, launched, ownCharacters, skirmishList } from './fixtures/skirmish';
import type { FixtureWorld } from './fixtures/types';
import { WORLDS } from './fixtures/stress';
import { face, westmarch } from './fixtures/westmarch';

export interface StandInAnswer {
  status: number;
  body: unknown;
}

const ok = (body: unknown): StandInAnswer => ({ status: 200, body });
const missing: StandInAnswer = { status: 404, body: { error: strings.gallery.notInFixtures } };

/** Every world in one list, for the addresses that name a character or a homebrew row rather than a campaign. */
const allWorlds = (worlds: Record<number, FixtureWorld>): FixtureWorld[] => Object.values(worlds);

/** A roll's answer is fixed, never random: the gallery shows a result, it does not roll one. */
function rollResult(world: FixtureWorld | undefined, rollId: number): StandInAnswer {
  const roll = world?.pendingRolls.find((row) => row.id === rollId);
  if (!roll) return missing;
  const result: RollResult = {
    id: roll.id,
    purpose: roll.purpose,
    expr: roll.expr,
    total: 19,
    output: `${roll.expr}: [14] + 5 = 19`,
    groups: [{ value: 14, dice: [{ value: 14, modifiers: [] }] }, '+', 5],
    natural_d20: 14,
    natural: 14,
    dc: roll.dc,
    outcome: roll.dc === null ? null : 'success',
  };
  return ok(result);
}

/** The world a pending roll or decision belongs to, found by its id. */
function worldOf(worlds: Record<number, FixtureWorld>, find: (world: FixtureWorld) => boolean): FixtureWorld | undefined {
  return allWorlds(worlds).find(find);
}

/** Answers one campaign's addresses: everything after /api/campaigns/<id>. */
function campaignAnswer(world: FixtureWorld, method: string, rest: string[], query: URLSearchParams): StandInAnswer {
  const [head, entityId, tail] = rest;
  const get = method === 'GET';
  switch (head) {
    case undefined:
      return method === 'DELETE' ? ok({ deleted: true, deleted_rows: 0 }) : missing;
    case 'restore':
      return ok({});
    case 'glossary':
      return ok(world.glossary);
    case 'rolls':
      return ok([]);
    case 'combat-log':
      return ok([...world.combatLog].reverse());
    case 'region':
      return get ? ok({ region: world.region, generating: false, failure: null }) : ok({ region: world.region });
    case 'region-map':
      return ok({ map: world.regionMap });
    case 'settings':
      return ok(world.settings);
    case 'pending-rolls':
      return ok(world.pendingRolls);
    case 'decisions':
      return ok(world.decisions);
    case 'reactions':
      return ok([]);
    case 'combat':
      return combatAnswer(world, entityId, tail, query);
    case 'rewind':
      return ok({ reverted_events: 0, cancelled_rolls: 0, checkpoint_at: '2026-12-12T18:00:00.000Z' });
    case 'rumours': {
      const scope = query.get('scope');
      return ok(scope ? world.rumours.filter((rumour) => rumour.scope === scope) : world.rumours);
    }
    case 'journal':
      if (get) return ok(world.snapshot.journal ?? []);
      return ok({ id: 999, chapter_id: world.snapshot.story?.chapter?.id ?? null, text: '', created_at: '2026-12-12T20:00:00.000Z' });
    case 'codex':
      return ok({ entities: world.codex });
    case 'entities':
      return entityAnswer(world, Number(entityId), tail);
    case 'library':
      return ok(world.library);
    case 'play-profile':
      return ok(world.playProfile);
    case 'tactics':
      return ok(world.tactics);
    case 'world':
      return ok({ world: world.world });
    case 'character':
      return ok({ character: { name: world.snapshot.pc?.name ?? '' } });
    default:
      return missing;
  }
}

/** The fight's routes: the previews answer from the fight fixtures, and the gallery never acts, so the act route refuses. */
function combatAnswer(world: FixtureWorld, route: string | undefined, kind: string | undefined, query: URLSearchParams): StandInAnswer {
  if (route === 'preview' && kind === 'move') {
    const to = { x: Number(query.get('x')), y: Number(query.get('y')) };
    const retreat = retreatPreview.path[retreatPreview.path.length - 1]!;
    return ok(to.x === retreat.x && to.y === retreat.y ? retreatPreview : { ...stepPreview, path: [to] });
  }
  if (route === 'preview' && kind === 'attack') return ok(javelinAim);
  if (route === 'act') return { status: 409, body: { error: strings.gallery.notInFixtures } };
  return ok({ undone: 'nothing', state: world.battle, log: world.combatLog });
}

function entityAnswer(world: FixtureWorld, id: number, tail: string | undefined): StandInAnswer {
  const entity = world.entities.find((row) => row.id === id);
  if (!entity) return missing;
  switch (tail) {
    case undefined:
      return ok(entity);
    case 'tree':
      return ok({ tree: world.trees[id] ?? { id, name: entity.name, kind: entity.kind, relation: null, links: [] } });
    case 'town-map':
      return world.townMaps[id] ? ok(world.townMaps[id]) : missing;
    case 'buildings':
      return ok({ buildings: world.buildings[id] ?? [] });
    case 'timeline':
      return ok({ timeline: world.timelines[id] ?? [] });
    default:
      return missing;
  }
}

/** The skirmish routes: the listing, the bestiary by name, the player's characters, a fixed difficulty word and a fixed launch. */
function skirmishAnswer(verb: string, idText: string | undefined, action: string | undefined, query: URLSearchParams): StandInAnswer {
  if (idText === undefined) return verb === 'POST' ? { status: 201, body: launched } : ok(skirmishList);
  if (idText === 'bestiary') {
    const wanted = (query.get('q') ?? '').trim().toLowerCase();
    return ok({ creatures: bestiary.filter((creature) => creature.name.toLowerCase().includes(wanted)) });
  }
  if (idText === 'characters') return ok({ characters: ownCharacters });
  if (idText === 'difficulty') return ok({ difficulty: 'Moderate' });
  const found = skirmishList.skirmishes.find((item) => item.id === Number(idText));
  if (!found) return missing;
  if (action === 'rematch') return { status: 201, body: launched };
  if (action === 'abandon') return ok({ skirmish: { ...found, state: 'ended' } });
  return missing;
}

/** The fixture answer for one request; addresses outside /api/ are not the stand-in's and answer null. */
export function answer(method: string, address: string, worlds: Record<number, FixtureWorld> = WORLDS): StandInAnswer | null {
  const url = new URL(address, 'http://gallery.invalid');
  if (!url.pathname.startsWith('/api/')) return null;
  const parts = url.pathname.slice('/api/'.length).split('/').filter(Boolean).map(decodeURIComponent);
  const query = url.searchParams;
  const verb = method.toUpperCase();
  const [area, idText, action] = parts;
  const id = Number(idText);
  const list = allWorlds(worlds);

  switch (area) {
    case 'campaigns': {
      if (idText === undefined) return verb === 'POST' ? ok(westmarch.campaigns[0]) : ok(westmarch.campaigns);
      const world = worlds[id];
      return world ? campaignAnswer(world, verb, parts.slice(2), query) : missing;
    }
    case 'rolls': {
      const world = worldOf(worlds, (w) => w.pendingRolls.some((row) => row.id === id));
      if (action === 'boost') {
        const roll = world?.pendingRolls.find((row) => row.id === id);
        return roll ? ok({ ...roll, boosts_chosen: (roll.boosts_available ?? []).map((boost) => boost.id) }) : missing;
      }
      return rollResult(world, id);
    }
    case 'decisions': {
      const world = worldOf(worlds, (w) => w.decisions.some((row) => row.id === id));
      const decision = world?.decisions.find((row) => row.id === id);
      if (!decision) return missing;
      return ok({ decision: 'accept', summary: decisionTitle(decision), applied: true, name: decisionTitle(decision), power_label: 'within' });
    }
    case 'characters': {
      if (action === 'sheet') {
        const sheet = list.flatMap((world) => world.sheets).find((row) => row.id === id);
        return sheet ? ok(sheet) : missing;
      }
      if (action === 'level-up') {
        const found = list.find((world) => world.levelUp.character_id === id)?.levelUp;
        if (!found) return missing;
        return verb === 'GET' ? ok(found) : ok({ name: '', level: found.level_up?.to_level ?? 0 });
      }
      if (action === 'portrait') return ok({ path: face('#d9b48f', '#5b6b7a', '#e9dcc0') });
      return ok({});
    }
    case 'homebrew': {
      const row = list.flatMap((world) => [...world.library.campaign, ...world.library.library]).find((entry) => entry.id === id);
      return row ? ok({ ...row, scope: 'library' }) : missing;
    }
    case 'srd':
      if (idText === 'spells') {
        const names = (query.get('names') ?? '').split(',');
        const known: Record<string, OptionDetail> = {};
        for (const world of list) Object.assign(known, world.spellDetails);
        return ok({ details: Object.fromEntries(names.filter((name) => name in known).map((name) => [name, known[name]])) });
      }
      if (idText === 'options') {
        const world = worlds[Number(query.get('campaign_id'))] ?? westmarch;
        return ok(world.characterOptions);
      }
      return missing;
    case 'portraits':
      if (idText === 'status') return ok({ enabled: true });
      return verb === 'POST' ? ok({ path: face('#7f9a52', '#5a3d22', '#d8cdb8') }) : missing;
    case 'presets':
      return ok(westmarch.presets);
    case 'skirmishes':
      return skirmishAnswer(verb, idText, action, query);
    case 'reactions': {
      // The gallery's cards are let go, whichever option was pressed: it shows the card leave, not what the engine would do.
      const card = [leavingReach, sixOptions].find((row) => row.id === id);
      return card ? ok({ ...card, answered_at: '2026-12-12T19:16:05.000Z', choice: 'pass', source: 'player' }) : missing;
    }
    default:
      return missing;
  }
}

/** The slice of `window` the stand-in replaces; tests hand in their own. */
export interface FetchScope {
  fetch: typeof fetch;
}

const addressOf = (input: RequestInfo | URL): string =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

const methodOf = (input: RequestInfo | URL, init?: RequestInit): string =>
  init?.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET');

/** Wraps `scope.fetch` so /api/ requests are answered from fixtures; the returned function puts the real one back. */
export function installStandIn(scope: FetchScope, worlds: Record<number, FixtureWorld> = WORLDS): () => void {
  const real = scope.fetch;
  const standIn: typeof fetch = (input, init) => {
    const found = answer(methodOf(input, init), addressOf(input), worlds);
    if (found === null) return real.call(scope, input, init);
    const body = JSON.stringify(found.body);
    return Promise.resolve(new Response(body, { status: found.status, headers: { 'content-type': 'application/json' } }));
  };
  scope.fetch = standIn;
  return () => {
    if (scope.fetch === standIn) scope.fetch = real;
  };
}
