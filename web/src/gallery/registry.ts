// The gallery's registry: every component under src/components and src/shell, with a normal entry and its stress entries.
// A component added without an entry here fails test/gallery.test.ts.
import type { Component } from 'svelte';
import ActionPicker from '../components/ActionPicker.svelte';
import Battle from '../components/Battle.svelte';
import BattleMap from '../components/BattleMap.svelte';
import BuildingPlan from '../components/BuildingPlan.svelte';
import CampaignPicker from '../components/CampaignPicker.svelte';
import CharacterSheet from '../components/CharacterSheet.svelte';
import ClosingCard from '../components/ClosingCard.svelte';
import Codex from '../components/Codex.svelte';
import CombatantCard from '../components/CombatantCard.svelte';
import Companions from '../components/Companions.svelte';
import DeathCard from '../components/DeathCard.svelte';
import DecisionDialog from '../components/DecisionDialog.svelte';
import DiceLog from '../components/DiceLog.svelte';
import EncounterSummary from '../components/EncounterSummary.svelte';
import Entity from '../components/Entity.svelte';
import EntityTree from '../components/EntityTree.svelte';
import FightLog from '../components/FightLog.svelte';
import Glossary from '../components/Glossary.svelte';
import Heard from '../components/Heard.svelte';
import Help from '../components/Help.svelte';
import InitiativeBar from '../components/InitiativeBar.svelte';
import Journal from '../components/Journal.svelte';
import LastScene from '../components/LastScene.svelte';
import Library from '../components/Library.svelte';
import NewStory from '../components/NewStory.svelte';
import Now from '../components/Now.svelte';
import Objectives from '../components/Objectives.svelte';
import PlayProfile from '../components/PlayProfile.svelte';
import Portrait from '../components/Portrait.svelte';
import PowerReport from '../components/PowerReport.svelte';
import ReactionCard from '../components/ReactionCard.svelte';
import RegionMap from '../components/RegionMap.svelte';
import RegionMapPanel from '../components/RegionMapPanel.svelte';
import RegionPanel from '../components/RegionPanel.svelte';
import RollPrompt from '../components/RollPrompt.svelte';
import Settings from '../components/Settings.svelte';
import Skirmish from '../components/Skirmish.svelte';
import SkirmishFoes from '../components/SkirmishFoes.svelte';
import SkirmishParty from '../components/SkirmishParty.svelte';
import SkirmishShelf from '../components/SkirmishShelf.svelte';
import Story from '../components/Story.svelte';
import Threads from '../components/Threads.svelte';
import TipCard from '../components/TipCard.svelte';
import TownMap from '../components/TownMap.svelte';
import TurnBar from '../components/TurnBar.svelte';
import WizardAbilities from '../components/WizardAbilities.svelte';
import WizardCharacter from '../components/WizardCharacter.svelte';
import WizardSetting from '../components/WizardSetting.svelte';
import WizardTone from '../components/WizardTone.svelte';
import WorldPanel from '../components/WorldPanel.svelte';
import { closingChoices, closingWords } from '../lib/closing';
import { conditionEffects, surprisedIds, totals } from '../lib/combat.svelte';
import { initiativeSlot } from '../lib/unseen';
import { TIP_IDS } from '../lib/tips';
import { defaultDials } from '../lib/presets';
import { standardScores } from '../lib/wizard';
import Chronicle from '../shell/Chronicle.svelte';
import PageView from '../shell/PageView.svelte';
import PartyRail from '../shell/PartyRail.svelte';
import { trail } from '../shell/router';
import TopBar from '../shell/TopBar.svelte';
import Trail from '../shell/Trail.svelte';
import OverlayDemo from './demos/OverlayDemo.svelte';
import ShellDemo from './demos/ShellDemo.svelte';
import { DEFEATS, leavingReach, sixOptions } from './fixtures/cards';
import { bossUp, javelinAim, longRefusal, retreatPreview, windowAmbush, windowStress } from './fixtures/fight';
import { casterTurn, longTurn } from './fixtures/pickers';
import { markerFight, unseenTurn } from './fixtures/unseen';
import {
  abandoned,
  defeat,
  ownCharacters,
  ownCharactersLong,
  skirmishEmpty,
  skirmishList,
  skirmishSaveCard,
  skirmishStress,
  twelveFoes,
  victory,
} from './fixtures/skirmish';
import { empty, EMPTY_ID, LONG_NAME, overBudget, stress } from './fixtures/stress';
import type { FixtureWorld } from './fixtures/types';
import { face, PLACE, vigilReport, westmarch } from './fixtures/westmarch';
import { decisionStore, noop, noopAsync, reactionStore, rollStore, sweepStore, turnDemo } from './stores';

export type GroupId = 'stage' | 'page' | 'card' | 'lens' | 'line' | 'part' | 'shell';
export const GROUPS: readonly GroupId[] = ['stage', 'page', 'card', 'lens', 'line', 'part', 'shell'];

/** Which entry a demo is: the normal one, or one of the ways the stress set pushes it. */
export type VariantId = 'normal' | 'long' | 'empty' | 'narrow' | 'folded';

export interface Demo {
  variant: VariantId;
  // Each demo carries its own component's props, checked where `demo` builds it.
  component: Component<any>;
  props: Record<string, unknown>;
}

export interface Entry {
  /** The component's file under src/, as "components/Battle.svelte". */
  file: string;
  group: GroupId;
  /** Too wide to sit beside its stress entry: the entries stack. */
  wide?: boolean;
  normal: Demo;
  stress: Demo[];
}

/** A component listed without entries, with the gallery's reason. */
export interface Exemption {
  file: string;
  group: GroupId;
  reason: string;
}

/** Nothing under src/components or src/shell needs one today: the containers are shown filled with real components. */
export const EXEMPTIONS: readonly Exemption[] = [];

function demo<P extends Record<string, any>>(variant: VariantId, component: Component<P>, props: P): Demo {
  return { variant, component, props };
}

/** Both worlds the stress entries draw on: the long one, then the empty one. */
const STRESS: Array<[VariantId, FixtureWorld]> = [
  ['long', stress],
  ['empty', empty],
];

/** One demo per world: the normal set, then each stress world. */
function perWorld(make: (world: FixtureWorld, variant: VariantId) => Demo, worlds = STRESS): Pick<Entry, 'normal' | 'stress'> {
  return { normal: make(westmarch, 'normal'), stress: worlds.map(([variant, world]) => make(world, variant)) };
}

const portraitOf = (combatant: { portrait_path: string | null }): string | null => combatant.portrait_path;

/** Every entry, built fresh: each store-backed entry gets its own store, its timer starting now. */
export function buildEntries(now: string = new Date().toISOString()): Entry[] {
  const longOnly: Array<[VariantId, FixtureWorld]> = [['long', stress]];
  const nameOf = (world: FixtureWorld) => (id: number): string => world.battle.combatants.find((c) => c.id === id)?.name ?? `#${id}`;
  /** Bram's turn in a fight the window runs: a walk previewed out of the wolf's reach and a javelin aimed at the prone goblin. */
  const bramsTurn = () =>
    turnDemo(windowAmbush, westmarch.campaignId, { plan: { cell: { x: 2, y: 3 }, preview: retreatPreview }, armed: 'Javelin', targetId: 4, aim: { targetId: 4, action: 'Javelin', preview: javelinAim } });
  const westmarchLog = westmarch.combatLog;

  return [
    // --- stages ---
    {
      file: 'components/Battle.svelte', group: 'stage', wide: true,
      normal: demo('normal', Battle, { battle: windowAmbush, log: westmarchLog, totals: totals(westmarchLog), campaignId: westmarch.campaignId, portraitOf, turn: bramsTurn(), keyless: true }),
      stress: [
        ...STRESS.map(([v, w]) => demo(v, Battle, { battle: w.battle, log: w.combatLog, totals: totals(w.combatLog), campaignId: w.campaignId, portraitOf, keyless: true })),
        demo('long', Battle, { battle: markerFight, log: westmarchLog, totals: totals(westmarchLog), campaignId: westmarch.campaignId, portraitOf, turn: turnDemo(markerFight, westmarch.campaignId), keyless: true }),
      ],
    },
    {
      file: 'components/Story.svelte', group: 'stage', wide: true,
      ...perWorld((w, v) => demo(v, Story, { snapshot: w.snapshot, showSecrets: false, onrewound: noop })),
    },
    {
      file: 'components/CampaignPicker.svelte', group: 'stage', wide: true,
      normal: demo('normal', CampaignPicker, { campaigns: westmarch.campaigns, onpick: noop, onrefresh: noopAsync, onnew: noop, onskirmish: noop }),
      stress: [
        ...STRESS.map(([v, w]) => demo(v, CampaignPicker, { campaigns: w.campaigns, onpick: noop, onrefresh: noopAsync, onnew: noop, onskirmish: noop })),
        // A skirmish save among the stories, as it shows until the server lists it apart.
        demo('long', CampaignPicker, { campaigns: [...westmarch.campaigns, skirmishSaveCard], onpick: noop, onrefresh: noopAsync, onnew: noop, onskirmish: noop }),
      ],
    },
    {
      file: 'components/Skirmish.svelte', group: 'stage', wide: true,
      normal: demo('normal', Skirmish, { onopen: noop, initial: skirmishList, characters: ownCharacters }),
      stress: [
        demo('long', Skirmish, { onopen: noop, initial: skirmishStress, characters: ownCharactersLong }),
        demo('empty', Skirmish, { onopen: noop, initial: skirmishEmpty, characters: null }),
      ],
    },
    {
      file: 'components/SkirmishShelf.svelte', group: 'stage', wide: true,
      normal: demo('normal', SkirmishShelf, { skirmishes: skirmishList.skirmishes, onopen: noop, onchanged: noop }),
      stress: [
        demo('long', SkirmishShelf, { skirmishes: skirmishStress.skirmishes, onopen: noop, onchanged: noop }),
        demo('empty', SkirmishShelf, { skirmishes: [], onopen: noop, onchanged: noop }),
      ],
    },
    {
      file: 'components/NewStory.svelte', group: 'stage', wide: true,
      normal: demo('normal', NewStory, { onclose: noop, onopen: noop }),
      stress: [demo('narrow', NewStory, { onclose: noop, onopen: noop })],
    },
    {
      file: 'components/WizardSetting.svelte', group: 'stage',
      ...perWorld((w, v) => demo(v, WizardSetting, { presets: w.presets.presets, selected: w.presets.presets[0]?.id ?? null, onselect: noop })),
    },
    {
      file: 'components/WizardTone.svelte', group: 'stage',
      ...perWorld((w, v) =>
        demo(v, WizardTone, {
          dials: w.presets.tone_dials,
          values: defaultDials(w.presets.presets[0]?.id ?? null, w.presets.tone_dials),
          fields: w.presets.session_zero_fields,
          lines: v === 'long' ? w.card.stakes : '',
          veils: v === 'long' ? w.card.why : '',
          ondial: noop,
          onlines: noop,
          onveils: noop,
        }),
      ),
    },
    {
      file: 'components/WizardCharacter.svelte', group: 'stage', wide: true,
      ...perWorld((w, v) => demo(v, WizardCharacter, { campaignId: w.campaignId, suggested: w.presets.presets[0]?.suggested_classes ?? [], onskip: noop, ondone: noop })),
    },
    {
      file: 'components/WizardAbilities.svelte', group: 'stage',
      normal: demo('normal', WizardAbilities, {
        method: 'standard_array', abilities: standardScores(), bonusOption: null, allowed: ['str', 'dex', 'con'], background: 'Soldier',
        problems: {}, onmethod: noop, onscores: noop, onbonus: noop,
      }),
      stress: [
        demo('long', WizardAbilities, {
          method: 'point_buy', abilities: { str: 15, dex: 15, con: 15, int: 15, wis: 15, cha: 15 }, bonusOption: null,
          allowed: ['str', 'dex', 'con'], background: stress.snapshot.pc?.background ?? '',
          problems: { abilities: stress.card.stakes, bonuses: stress.card.why }, onmethod: noop, onscores: noop, onbonus: noop,
        }),
      ],
    },
    {
      file: 'components/RegionPanel.svelte', group: 'stage',
      ...perWorld((w, v) => demo(v, RegionPanel, { campaignId: w.campaignId, initial: w.region, onchange: noop })),
    },

    // --- pages ---
    {
      file: 'components/CharacterSheet.svelte', group: 'page',
      ...perWorld((w, v) => demo(v, CharacterSheet, { pc: w.snapshot.pc, cheat: w.settings.cheat_mode, concentration: v === 'long' ? 'Bless' : null })),
    },
    {
      file: 'components/CompanionSheet.svelte', group: 'page',
      ...perWorld((w, v) => demo(v, OverlayDemo, { request: { kind: 'companion', characterId: w.sheets[0]?.id ?? 0 } })),
    },
    { file: 'components/Companions.svelte', group: 'page', ...perWorld((w, v) => demo(v, Companions, { companions: w.snapshot.companions ?? [] })) },
    { file: 'components/Codex.svelte', group: 'page', ...perWorld((w, v) => demo(v, Codex, { campaignId: w.campaignId, version: 0, showSecrets: false })) },
    {
      file: 'components/Entity.svelte', group: 'page',
      ...perWorld((w, v) => demo(v, Entity, { campaignId: w.campaignId, entityId: PLACE, version: 0, showSecrets: false, onpick: noop, onback: noop })),
    },
    { file: 'components/EntityTree.svelte', group: 'page', ...perWorld((w, v) => demo(v, EntityTree, { tree: w.trees[w.pageEntityId] ?? { id: 0, name: '', kind: 'npc', relation: null, links: [] }, onpick: noop })) },
    {
      file: 'components/Journal.svelte', group: 'page',
      ...perWorld((w, v) => demo(v, Journal, { campaignId: w.campaignId, entries: w.snapshot.journal ?? [], chapter: w.snapshot.story?.chapter ?? null, recaps: w.snapshot.story?.recaps ?? [] })),
    },
    { file: 'components/Glossary.svelte', group: 'page', ...perWorld((w, v) => demo(v, Glossary, { entries: w.glossary, chapterId: w.snapshot.story?.chapter?.id ?? null })) },
    { file: 'components/Library.svelte', group: 'page', ...perWorld((w, v) => demo(v, Library, { campaignId: w.campaignId, version: 0 })) },
    {
      file: 'components/PlayProfile.svelte', group: 'page',
      ...perWorld((w, v) => demo(v, PlayProfile, { campaignId: w.campaignId, characterId: w.snapshot.pc?.id ?? null, version: 0 })),
    },
    { file: 'components/DiceLog.svelte', group: 'page', ...perWorld((w, v) => demo(v, DiceLog, { rolls: w.rolls, cheat: w.settings.cheat_mode })) },
    { file: 'components/WorldPanel.svelte', group: 'page', ...perWorld((w, v) => demo(v, WorldPanel, { campaignId: w.campaignId, version: 0 })) },
    {
      file: 'components/Settings.svelte', group: 'page', wide: true,
      ...perWorld((w, v) => demo(v, Settings, { campaignId: w.campaignId, settings: w.settings, onchange: noop }), longOnly),
    },
    { file: 'components/Objectives.svelte', group: 'page', ...perWorld((w, v) => demo(v, Objectives, { quests: w.snapshot.open_quests, chapterId: w.snapshot.story?.chapter?.id ?? null })) },
    {
      file: 'components/Threads.svelte', group: 'page',
      ...perWorld((w, v) =>
        demo(v, Threads, { threads: w.snapshot.story?.threads ?? [], clues: w.snapshot.story?.clues ?? [], rumours: w.snapshot.rumours ?? [], campaignId: w.campaignId, showSecrets: false, store: null }),
      ),
    },
    { file: 'components/Heard.svelte', group: 'page', ...perWorld((w, v) => demo(v, Heard, { campaignId: w.campaignId, rumours: w.snapshot.rumours ?? [] })) },
    {
      file: 'components/EncounterSummary.svelte', group: 'page',
      ...perWorld((w, v) => demo(v, EncounterSummary, { end: w.encounterEnd })),
    },
    {
      file: 'components/Lightbox.svelte', group: 'page',
      normal: demo('normal', OverlayDemo, { request: { kind: 'lightbox', src: westmarch.snapshot.pc?.portrait_path ?? undefined, caption: westmarch.snapshot.pc?.name } }),
      stress: [demo('long', OverlayDemo, { request: { kind: 'lightbox', src: face('#e6c3a5', '#3d4f5e', '#2a2a2a'), caption: stress.snapshot.campaign.name } })],
    },

    // --- cards ---
    {
      file: 'components/RollPrompt.svelte', group: 'card', wide: true,
      ...perWorld((w, v) =>
        demo(v, RollPrompt, {
          prompt: rollStore(w, now), cheat: w.settings.cheat_mode, inspiration: w.snapshot.pc?.inspiration === 1,
          dcDisclosure: w.settings.dc_disclosure, timeoutS: w.settings.roll_timeout_s, onresolved: noop,
        }),
      ),
    },
    {
      file: 'components/DecisionDialog.svelte', group: 'card', wide: true,
      ...perWorld((w, v) => demo(v, DecisionDialog, { decisions: decisionStore(w, now), timeoutS: w.settings.roll_timeout_s, onresolved: noop })),
    },
    {
      file: 'components/ReactionCard.svelte', group: 'card', wide: true,
      normal: demo('normal', ReactionCard, { reactions: reactionStore(leavingReach) }),
      stress: [
        demo('long', ReactionCard, { reactions: reactionStore(sixOptions) }),
        demo('long', ReactionCard, { reactions: reactionStore(sixOptions, longRefusal) }),
      ],
    },
    {
      file: 'components/ClosingCard.svelte', group: 'card', wide: true,
      normal: demo('normal', ClosingCard, { said: closingWords({ outcome: 'victory', record: victory }), choices: closingChoices({ skirmishId: 1, hasCheckpoint: true }), onchoose: noopAsync }),
      stress: [
        ...DEFEATS.map((detail) =>
          demo('long', ClosingCard, { said: closingWords({ outcome: 'defeat', detail, record: defeat }), choices: closingChoices({ skirmishId: 1, hasCheckpoint: true }), onchoose: noopAsync }),
        ),
        demo('long', ClosingCard, { said: closingWords({ outcome: 'other', record: abandoned }), choices: closingChoices({ skirmishId: 1, hasCheckpoint: false }), onchoose: noopAsync }),
        demo('empty', ClosingCard, { said: closingWords({ outcome: 'victory', record: null }), choices: closingChoices({ skirmishId: null, hasCheckpoint: false }), onchoose: noopAsync }),
      ],
    },
    {
      file: 'components/DeathCard.svelte', group: 'card', wide: true,
      normal: demo('normal', DeathCard, { name: 'Bram', fightOver: false, choices: ['fight-on', 'rewind', 'back'], onchoose: noopAsync, onkeep: noopAsync }),
      stress: [
        demo('long', DeathCard, { name: LONG_NAME, fightOver: true, choices: ['rewind', 'again', 'back'], onchoose: noopAsync, onkeep: noopAsync }),
        demo('long', DeathCard, { name: LONG_NAME, fightOver: false, choices: ['fight-on', 'rewind', 'back'], onchoose: noopAsync, onkeep: noopAsync }),
      ],
    },
    {
      file: 'components/TipCard.svelte', group: 'card', wide: true,
      normal: demo('normal', TipCard, { tip: TIP_IDS[0], ondismiss: noop, onoff: noop, keyless: true }),
      stress: TIP_IDS.slice(1).map((tip) => demo('long', TipCard, { tip, ondismiss: noop, onoff: noop, keyless: true })),
    },
    {
      file: 'components/LevelUp.svelte', group: 'card',
      ...perWorld((w, v) => demo(v, OverlayDemo, { request: { kind: 'levelUp', characterId: w.levelUp.character_id } }), longOnly),
    },
    {
      file: 'components/PowerReport.svelte', group: 'card',
      normal: demo('normal', PowerReport, { report: vigilReport, open: true }),
      stress: [demo('long', PowerReport, { report: overBudget, open: true })],
    },

    // --- maps and lenses ---
    {
      file: 'components/BattleMap.svelte', group: 'lens', wide: true,
      normal: demo('normal', BattleMap, { battle: windowAmbush, log: westmarchLog, campaignId: westmarch.campaignId, turn: bramsTurn() }),
      stress: [
        ...STRESS.map(([v, w]) => demo(v, BattleMap, { battle: w.battle, log: w.combatLog, campaignId: w.campaignId })),
        demo('long', BattleMap, { battle: markerFight, log: westmarchLog, campaignId: westmarch.campaignId }),
      ],
    },
    { file: 'components/RegionMap.svelte', group: 'lens', ...perWorld((w, v) => demo(v, RegionMap, { map: w.regionMap })) },
    { file: 'components/RegionMapPanel.svelte', group: 'lens', ...perWorld((w, v) => demo(v, RegionMapPanel, { campaignId: w.campaignId, version: 0 })) },
    {
      file: 'components/TownMap.svelte', group: 'lens',
      ...perWorld((w, v) => {
        const map = w.townMaps[PLACE] ?? { name: '', kind: 'village' as const, geojson: { type: 'FeatureCollection', features: [] } };
        return demo(v, TownMap, { name: map.name, kind: map.kind, geojson: map.geojson });
      }, longOnly),
    },
    {
      file: 'components/BuildingPlan.svelte', group: 'lens',
      ...perWorld((w, v) => {
        const building = w.buildings[PLACE]?.[0] ?? { name: '', kind: '', plan: { floors: [] } };
        return demo(v, BuildingPlan, { name: building.name, kind: building.kind, plan: building.plan });
      }, longOnly),
    },

    // --- lines ---
    { file: 'components/Now.svelte', group: 'line', ...perWorld((w, v) => demo(v, Now, { now: w.snapshot.now ?? null })) },
    {
      file: 'components/InitiativeBar.svelte', group: 'line', wide: true,
      normal: demo('normal', InitiativeBar, { combatants: westmarch.battle.combatants, activeId: westmarch.battle.active?.id ?? null, round: westmarch.battle.round, surprised: surprisedIds(westmarch.combatLog), portraitOf }),
      stress: [
        ...STRESS.map(([v, w]) => demo(v, InitiativeBar, { combatants: w.battle.combatants, activeId: w.battle.active?.id ?? null, round: w.battle.round, surprised: surprisedIds(w.combatLog), portraitOf })),
        demo('long', InitiativeBar, { combatants: unseenTurn.combatants, activeId: null, round: unseenTurn.round, surprised: new Set<number>(), portraitOf, unseenAt: initiativeSlot(unseenTurn) }),
      ],
    },
    {
      file: 'components/TurnBar.svelte', group: 'line', wide: true,
      normal: demo('normal', TurnBar, { turn: bramsTurn(), keyless: true }),
      stress: [
        demo('long', TurnBar, {
          turn: turnDemo(windowStress, stress.campaignId, { armed: 'Heavy Crossbow of Saint Wendreth', nudge: { action: true, bonus: true }, note: longRefusal }),
          keyless: true,
        }),
        demo('long', TurnBar, { turn: turnDemo(bossUp.state, westmarch.campaignId, { combat: sweepStore() }), keyless: true }),
        // Watching: the engine plays the party's turn too, and only the switch and Skip are live.
        demo('long', TurnBar, { turn: turnDemo({ ...windowAmbush, encounter: { ...windowAmbush.encounter, auto_party: true } }, westmarch.campaignId), keyless: true }),
        demo('long', TurnBar, { turn: turnDemo(unseenTurn, westmarch.campaignId), keyless: true }),
        demo('empty', TurnBar, { turn: turnDemo({ ...empty.battle, encounter: { ...empty.battle.encounter, driver: 'window' } }, EMPTY_ID), keyless: true }),
      ],
    },
    {
      file: 'components/ActionPicker.svelte', group: 'line', wide: true,
      normal: demo('normal', ActionPicker, { turn: turnDemo(casterTurn, westmarch.campaignId, { picker: { id: 'help', picks: { target_id: { kind: 'creature', id: 1 } } } }) }),
      stress: [
        // A slot choice that reaches three creatures, all three picked.
        demo('long', ActionPicker, {
          turn: turnDemo(casterTurn, westmarch.campaignId, {
            picker: { id: 'cast:Hold Person', picks: { slot_level: { kind: 'choice', options: [2] }, target_ids: { kind: 'creatures', ids: [3, 4, 6] } }, keyed: 7 },
          }),
        }),
        // An area centred on a cell, picked on the Goblin Boss.
        demo('long', ActionPicker, {
          turn: turnDemo(casterTurn, westmarch.campaignId, { picker: { id: 'cast:Flame Strike', picks: { slot_level: { kind: 'choice', options: [0] }, point: { kind: 'point', at: { x: 9, y: 4 } } } } }),
        }),
        // Two picks of a multiple choice, the second showing the field that waits on it.
        demo('long', ActionPicker, {
          turn: turnDemo(casterTurn, westmarch.campaignId, { picker: { id: 'feature:rallying_cry', picks: { option: { kind: 'choice', options: [0, 1] } } } }),
        }),
        // The whole turn bar of a level 11 caster: unavailable actions disabled with their reasons, a picker open.
        demo('long', TurnBar, {
          turn: turnDemo(casterTurn, westmarch.campaignId, { picker: { id: 'cast:Hold Person', picks: { slot_level: { kind: 'choice', options: [0] } } } }),
          keyless: true,
        }),
        demo('long', ActionPicker, {
          turn: turnDemo(longTurn, westmarch.campaignId, { picker: { id: 'ready', picks: { trigger: { kind: 'text', value: stress.card.why } }, error: longRefusal } }),
        }),
        demo('narrow', ActionPicker, {
          turn: turnDemo(casterTurn, westmarch.campaignId, { picker: { id: 'cast:Hold Person', picks: { slot_level: { kind: 'choice', options: [1] } } } }),
        }),
      ],
    },
    {
      file: 'components/LastScene.svelte', group: 'line',
      ...perWorld((w, v) => demo(v, LastScene, { scene: w.snapshot.previous_scene, recap: w.snapshot.last_recap, expanded: v === 'long' })),
    },

    // --- parts ---
    {
      file: 'components/CombatantCard.svelte', group: 'part',
      ...perWorld((w, v) => {
        const fighter = w.battle.combatants[0];
        return fighter
          ? demo(v, CombatantCard, { combatant: fighter, visibility: w.battle.encounter.visibility, active: true, campaignId: w.campaignId, portrait: fighter.portrait_path, effects: conditionEffects(w.combatLog), nameOf: nameOf(w) })
          : demo(v, CombatantCard, { combatant: westmarch.battle.combatants[3]!, visibility: 'hidden', campaignId: w.campaignId, distanceFt: null });
      }),
    },
    {
      file: 'components/FightLog.svelte', group: 'part',
      ...perWorld((w, v) => demo(v, FightLog, { log: w.combatLog, combatants: w.battle.combatants, totals: totals(w.combatLog) })),
    },
    {
      file: 'components/Help.svelte', group: 'part',
      normal: demo('normal', Help, { k: 'bloodied', text: westmarch.glossary[0]!.term, label: true }),
      stress: [demo('long', Help, { help: { title: LONG_NAME, text: stress.card.why }, text: stress.card.what, lead: stress.card.stakes, head: stress.card.odds })],
    },
    {
      file: 'components/Portrait.svelte', group: 'part',
      normal: demo('normal', Portrait, { path: westmarch.snapshot.pc?.portrait_path ?? null, monogram: 'B', size: 64, round: true, name: westmarch.snapshot.pc?.name ?? '' }),
      stress: [demo('long', Portrait, { path: null, monogram: LONG_NAME.slice(0, 1), size: 24, name: LONG_NAME })],
    },
    {
      file: 'components/SkirmishFoes.svelte', group: 'part',
      normal: demo('normal', SkirmishFoes, {
        limits: skirmishList.limits.foes, sizes: skirmishList.limits.sizes, foes: [{ creature: 'Goblin Warrior', count: 4 }, { creature: 'Goblin Boss', count: 1 }],
        size: null, query: 'gob', onfoes: noop, onsize: noop,
      }),
      stress: [
        demo('long', SkirmishFoes, { limits: skirmishList.limits.foes, sizes: skirmishList.limits.sizes, foes: twelveFoes, size: 'large', query: 'snake', onfoes: noop, onsize: noop }),
        demo('empty', SkirmishFoes, { limits: skirmishList.limits.foes, sizes: skirmishList.limits.sizes, foes: [], size: null, onfoes: noop, onsize: noop }),
      ],
    },
    {
      file: 'components/SkirmishParty.svelte', group: 'part',
      normal: demo('normal', SkirmishParty, { characters: ownCharacters, partyFrom: { character_id: 501, companion_ids: [502] }, onchange: noop }),
      stress: [
        demo('long', SkirmishParty, { characters: ownCharactersLong, partyFrom: { character_id: 601, companion_ids: [602, 603, 604] }, onchange: noop }),
        demo('empty', SkirmishParty, { characters: [], partyFrom: null, onchange: noop }),
      ],
    },
    { file: 'components/Fold.svelte', group: 'part', ...perWorld((w, v) => demo(v, ShellDemo, { part: 'fold', world: w })) },

    // --- the shell ---
    { file: 'shell/Desk.svelte', group: 'shell', wide: true, ...perWorld((w, v) => demo(v, ShellDemo, { part: 'desk', world: w })) },
    {
      file: 'shell/TopBar.svelte', group: 'shell', wide: true,
      ...perWorld((w, v) => demo(v, TopBar, { snapshot: w.snapshot, status: v === 'empty' ? 'offline' : 'live', error: null, dockCount: w.pendingRolls.length + w.decisions.length, onsettings: noop, onswitch: noop, onnew: noop })),
    },
    { file: 'shell/PartyRail.svelte', group: 'shell', ...perWorld((w, v) => demo(v, PartyRail, { pc: w.snapshot.pc, companions: w.snapshot.companions ?? [], onselect: noop })) },
    { file: 'shell/Stage.svelte', group: 'shell', wide: true, ...perWorld((w, v) => demo(v, ShellDemo, { part: 'stage', world: w })) },
    {
      file: 'shell/Drawer.svelte', group: 'shell',
      normal: demo('normal', ShellDemo, { part: 'drawer', world: westmarch }),
      stress: [demo('long', ShellDemo, { part: 'drawer', world: stress }), demo('folded', ShellDemo, { part: 'drawer', world: westmarch, open: false })],
    },
    { file: 'shell/Dock.svelte', group: 'shell', wide: true, ...perWorld((w, v) => demo(v, ShellDemo, { part: 'dock', world: w })) },
    { file: 'shell/CardFrame.svelte', group: 'shell', wide: true, ...perWorld((w, v) => demo(v, ShellDemo, { part: 'cardFrame', world: w }), longOnly) },
    {
      file: 'shell/Trail.svelte', group: 'shell',
      ...perWorld((w, v) => demo(v, Trail, { crumbs: trail({ name: 'page', campaign: w.campaignId, kind: 'person', id: w.pageEntityId }, w.snapshot.campaign.name), onnavigate: noop }), longOnly),
    },
    {
      file: 'shell/PageView.svelte', group: 'shell',
      ...perWorld((w, v) => demo(v, PageView, { campaignId: w.campaignId, entityId: w.pageEntityId, version: 0, showSecrets: false, onnavigate: noop, onback: noop })),
    },
    { file: 'shell/Chronicle.svelte', group: 'shell', ...perWorld((w, v) => demo(v, Chronicle, { recaps: w.snapshot.story?.recaps ?? [] })) },
  ];
}
