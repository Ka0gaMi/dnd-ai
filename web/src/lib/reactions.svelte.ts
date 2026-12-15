// Reaction cards: a party member may answer something a foe just did; the fight waits, with no timer, for the player's choice.
import { requests } from './api';

/** One choice on a card, in the player's words; the last is always "Let it go". */
export interface ReactionOption {
  id: string;
  label: string;
  /** What taking it does, in a short clause. */
  does: string;
}

/** A reaction card as the list route answers and the `pending_reaction` and `reaction_answered` events carry it. */
export interface ReactionCard {
  id: number;
  campaign_id: number;
  encounter_id: number;
  kind: 'opportunity_attack' | 'class_reaction';
  reactor_id: number;
  reactor_name: string;
  trigger_id: number | null;
  /** What set it off, as a sentence such as "Ghoul is leaving Borg's reach." */
  trigger: string;
  options: ReactionOption[];
  created_at: string;
  answered_at: string | null;
  choice: string | null;
  source: 'player' | 'auto' | null;
}

export const getReactions = (campaignId: number) => requests.getJson<ReactionCard[]>(`/api/campaigns/${campaignId}/reactions`);
export const answerReaction = (id: number, choice: string) =>
  requests.postChecked<ReactionCard>(`/api/reactions/${id}/answer`, { choice });

const inOrder = (cards: ReactionCard[]): ReactionCard[] => [...cards].sort((a, b) => a.id - b.id);

/** The open cards, oldest first: added from the event or the list once each, and dropped when anyone answers. */
export class ReactionStore {
  queue = $state<ReactionCard[]>([]);
  busy = $state(false);
  /** The answer route's refusal, written for the player. */
  error = $state<string | null>(null);
  /** Cards known to be answered, so a list fetched before the answer cannot bring one back. */
  private settled = new Set<number>();

  get current(): ReactionCard | null {
    return this.queue[0] ?? null;
  }

  /** The open cards from the list route; a card already held or already answered is not added again. */
  setOpen(rows: ReactionCard[]): void {
    const known = new Set(this.queue.map((card) => card.id));
    const fresh = rows.filter((card) => !known.has(card.id) && !this.settled.has(card.id) && card.answered_at === null);
    if (fresh.length > 0) this.queue = inOrder([...this.queue, ...fresh]);
  }

  /** A `pending_reaction` event. */
  add(card: ReactionCard): void {
    this.setOpen([card]);
  }

  /** A `reaction_answered` event, or the answer route's own reply: the card goes, whoever answered it. */
  answered(card: Pick<ReactionCard, 'id'>): void {
    this.settled.add(card.id);
    if (this.current?.id === card.id) {
      this.busy = false;
      this.error = null;
    }
    this.queue = this.queue.filter((row) => row.id !== card.id);
  }

  /** Sends the player's choice for the front card; a refusal stays on the card in the server's words. */
  async answer(choice: string, send: (id: number, choice: string) => Promise<ReactionCard> = answerReaction): Promise<void> {
    const card = this.current;
    if (!card || this.busy) return;
    this.busy = true;
    this.error = null;
    try {
      this.answered(await send(card.id, choice));
    } catch (failure) {
      if (this.current?.id === card.id) this.error = failure instanceof Error ? failure.message : String(failure);
    } finally {
      if (this.current?.id === card.id) this.busy = false;
    }
  }

  clear(): void {
    this.queue = [];
    this.settled.clear();
    this.busy = false;
    this.error = null;
  }
}
