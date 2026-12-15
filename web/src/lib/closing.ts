// The closing card of a fight the window runs: what the end says, in words and numbers from the server, and what it offers next.
import { strings } from '../shell/strings';
import { recordWords, type FightRecord, type SkirmishItem } from './skirmish';
import type { BattleState } from './types';

/** What a beaten party's foes do with it, as the server decided; nothing lasting is applied in a skirmish. */
export interface OutcomeDetail {
  defeat: string;
  by: string;
}

/** The ended fight's encounter as the battle state carries it, with the fields an older type leaves out. */
export type EndedEncounter = BattleState['encounter'] & { outcome_detail?: OutcomeDetail | null; auto_party?: boolean };

/** What one closing card says. */
export interface ClosingWords {
  heading: string;
  lines: string[];
  /** Waiting for the fight record, which the skirmish list brings once the fight has ended. */
  reading: boolean;
}

/** Damage dealt and taken by each side, summed from the record. */
function sideLines(record: FightRecord): string[] {
  return recordWords(record).sides.map((side) => {
    const dealt = side.rows.reduce((sum, row) => sum + row.damage_dealt, 0);
    const taken = side.rows.reduce((sum, row) => sum + row.damage_taken, 0);
    return strings.fightCards.closing.side(side.label, dealt, taken);
  });
}

/** The sentence for what these foes do with a beaten party, naming the foe; null when the server sent no detail. */
export function defeatSentence(detail: OutcomeDetail | null | undefined): string | null {
  if (!detail) return null;
  const words = strings.fightCards.closing;
  return (words.defeat[detail.defeat] ?? words.otherDefeat)(detail.by);
}

/** The closing card's words: a victory in numbers from the record, a defeat as what the foes do and that nothing is lost, a fight that was left as just that. */
export function closingWords(o: {
  outcome: string | null;
  detail?: OutcomeDetail | null;
  record: FightRecord | null;
  /** A skirmish's record is on its way; any other fight has none to wait for. */
  recordComing?: boolean;
}): ClosingWords {
  const words = strings.fightCards.closing;
  const outcome = o.outcome ?? o.record?.outcome ?? null;
  const heading = words.heading[outcome ?? 'none'] ?? words.heading.none!;
  if (outcome === 'defeat') {
    const sentence = defeatSentence(o.detail);
    return { heading, lines: [...(sentence ? [sentence] : []), words.nothingLost], reading: false };
  }
  if (outcome === 'retreat' || outcome === 'other') return { heading, lines: [words.left[outcome]!], reading: false };
  if (!o.record) return { heading, lines: outcome === 'victory' ? [words.won] : [], reading: o.recordComing ?? true };
  const said = recordWords(o.record);
  return { heading, lines: [said.rounds, said.biggest, said.dropped, ...sideLines(o.record)], reading: false };
}

export type ClosingChoice = 'same' | 'new' | 'rewind' | 'back';

/** What the closing card offers, as the server allows: another go once the skirmish is known, a rewind when there is a save point, and the way back. */
export function closingChoices(o: { skirmishId: number | null; hasCheckpoint: boolean }): ClosingChoice[] {
  const choices: ClosingChoice[] = [];
  if (o.skirmishId !== null) choices.push('same', 'new');
  if (o.hasCheckpoint) choices.push('rewind');
  choices.push('back');
  return choices;
}

/** The skirmish this save belongs to, from the listing, or null when it is not one or the list is not in. */
export function skirmishOf(list: readonly SkirmishItem[] | null, campaignId: number | null): SkirmishItem | null {
  if (!list || campaignId === null) return null;
  return list.find((item) => item.campaign_id === campaignId) ?? null;
}

/** The fight on screen has ended and was the window's: the closing card takes the Scene's head, the fight stays below. */
export function endedWindowFight(battle: BattleState | null | undefined): boolean {
  return battle?.encounter.status === 'ended' && battle.encounter.driver === 'window';
}
