// The shape of one fixture world: everything the gallery's entries and its request stand-in read.
import type { KnownBuilding, TownMapAnswer } from '../../lib/api';
import type { EncounterEnd } from '../../lib/combat.svelte';
import type { PendingDecision } from '../../lib/decisions.svelte';
import type { PresetFile } from '../../lib/presets';
import type { LevelUpAnswer, LibraryAnswer, OptionDetail, PlayProfile } from '../../lib/progression';
import type { PlayerRegionSummary } from '../../lib/region';
import type { PlayerRegionMap } from '../../lib/regionmap';
import type { CampaignSettings } from '../../lib/settings';
import type { DiceEntry } from '../../lib/dicelog';
import type { Tactics } from '../../lib/tactics';
import type { TimelineEntry } from '../../lib/timeline';
import type { CharacterOptions } from '../../lib/wizard';
import type { PlayerWorld } from '../../lib/world';
import type {
  BattleState,
  CampaignListItem,
  CodexListItem,
  CombatLogEntry,
  EntityView,
  GlossaryEntry,
  Pc,
  PendingRoll,
  Rumour,
  Snapshot,
  TreeNode,
} from '../../lib/types';

/** What the card frame's own entry puts in each slot. */
export interface CardSample {
  kind: string;
  asker: string | null;
  seconds: number | null;
  what: string;
  odds: string;
  stakes: string;
  notices: string;
  why: string;
  irreversible: boolean;
  /** At most three, the first on Enter. */
  actions: string[];
}

/** One world on fixture data, as the server would send it to the player's window and nothing more. */
export interface FixtureWorld {
  /** Every request the stand-in answers for this world names this campaign. */
  campaignId: number;
  snapshot: Snapshot;
  /** The shelf: this world's campaign and its neighbours. */
  campaigns: CampaignListItem[];
  battle: BattleState;
  /** The whole fight log, newest first, as the combat store keeps it. */
  combatLog: CombatLogEntry[];
  encounterEnd: EncounterEnd;
  /** The dice ledger, newest first. */
  rolls: DiceEntry[];
  pendingRolls: PendingRoll[];
  decisions: PendingDecision[];
  glossary: GlossaryEntry[];
  /** The fuller list of heard rumours behind the snapshot's handful. */
  rumours: Rumour[];
  codex: CodexListItem[];
  entities: EntityView[];
  trees: Record<number, TreeNode>;
  townMaps: Record<number, TownMapAnswer>;
  buildings: Record<number, KnownBuilding[]>;
  timelines: Record<number, TimelineEntry[]>;
  /** The entity each page entry opens on. */
  pageEntityId: number;
  library: LibraryAnswer;
  playProfile: PlayProfile;
  levelUp: LevelUpAnswer;
  world: PlayerWorld | null;
  region: PlayerRegionSummary | null;
  regionMap: PlayerRegionMap | null;
  settings: CampaignSettings;
  /** Companion sheets through the player's mask, by character id. */
  sheets: Pc[];
  presets: PresetFile;
  characterOptions: CharacterOptions;
  spellDetails: Record<string, OptionDetail>;
  tactics: Tactics;
  card: CardSample;
}
