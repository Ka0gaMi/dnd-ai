<script lang="ts">
  import type { Snippet } from 'svelte';
  import BattleMap from './BattleMap.svelte';
  import CombatantCard from './CombatantCard.svelte';
  import FightLog from './FightLog.svelte';
  import Help from './Help.svelte';
  import InitiativeBar from './InitiativeBar.svelte';
  import TurnBar from './TurnBar.svelte';
  import { untrack } from 'svelte';
  import { undoCombat } from '../lib/api';
  import { windowRun } from '../lib/beats';
  import { actionHelpKey } from '../lib/rulesHelp';
  import { cardDistanceFt, conditionEffects, liveCombat, splitHint, surprisedIds, type Totals } from '../lib/combat.svelte';
  import { TurnController } from '../lib/turn.svelte';
  import { initiativeSlot, isUnseenTurn, markersOf } from '../lib/unseen';
  import type { BattleState, Combatant, CombatLogEntry } from '../lib/types';
  import { strings } from '../shell/strings';

  let {
    battle,
    log,
    totals,
    campaignId,
    portraitOf = () => null,
    turn: given = null,
    keyless = false,
    closing,
  }: {
    battle: BattleState;
    log: CombatLogEntry[];
    totals: Map<number, Totals>;
    campaignId: number;
    portraitOf?: (combatant: Combatant) => string | null;
    /** The gallery hands in a controller already showing a preview; the window makes its own. */
    turn?: TurnController | null;
    /** Mounted without the fight's keys, as each gallery entry is. */
    keyless?: boolean;
    /** The closing card of an ended fight the window ran: it heads the panel, and the fight stays on show below it. */
    closing?: Snippet;
  } = $props();

  // One controller for the panel's life: the map, the turn bar and the keys share it.
  // svelte-ignore state_referenced_locally
  const turn = given ?? new TurnController(liveCombat());
  $effect.pre(() => {
    const shown = battle;
    const id = campaignId;
    untrack(() => turn.sync(shown, id));
  });

  const byWindow = $derived(windowRun(battle));
  const listed = $derived(byWindow ? turn.sorted.listed : battle.legal_actions);

  const party = $derived(battle.combatants.filter((c) => c.team === 'party'));
  const foes = $derived(battle.combatants.filter((c) => c.team !== 'party'));
  const markers = $derived(markersOf(battle));
  const active = $derived(battle.combatants.find((c) => c.id === battle.active?.id) ?? null);
  const pc = $derived(battle.combatants.find((c) => c.kind === 'pc') ?? null);
  const effects = $derived(conditionEffects(log));
  const surprised = $derived(surprisedIds(log));
  const names = $derived(new Map(battle.combatants.map((c) => [c.id, c.name])));
  const nameOf = (id: number): string => names.get(id) ?? 'someone';

  /** A reaction card holds the fight: Undo waits until it is answered. */
  const reacting = $derived(turn.combat?.reactionHeld ?? false);

  let confirmUndo = $state(false);
  let undoNote = $state<string | null>(null);

  /** One click asks, the second takes the last combat call back; the event redraws the fight. */
  async function undo(): Promise<void> {
    try {
      await undoCombat(campaignId);
      undoNote = strings.battle.undo.done;
    } catch (failure) {
      undoNote = failure instanceof Error ? failure.message : String(failure);
    }
    confirmUndo = false;
  }
</script>

{#snippet undoControls()}
  {#if !reacting}
    <button type="button" class="label undo" aria-expanded={confirmUndo} onclick={() => (confirmUndo = !confirmUndo)}>
      {strings.battle.undo.ask}
    </button>
    {#if confirmUndo}
      <button type="button" class="label undo go" onclick={undo}>{strings.battle.undo.confirm}</button>
    {/if}
  {/if}
  {#if undoNote}<span class="muted note">{undoNote}</span>{/if}
{/snippet}

{#if closing}
  {@render closing()}
{:else if !byWindow}
  <div class="head">{@render undoControls()}</div>
{/if}

<InitiativeBar
  combatants={battle.combatants}
  activeId={battle.active?.id ?? null}
  round={battle.round}
  {surprised}
  {portraitOf}
  unseenAt={initiativeSlot(battle)}
/>

<BattleMap {battle} {log} {campaignId} turn={byWindow ? turn : null} />

{#if byWindow}
  <TurnBar {turn} undo={undoControls} {keyless} />
{/if}

<section>
  <h2 class="section-title">Your side</h2>
  <div class="cards">
    {#each party as combatant (combatant.id)}
      <CombatantCard
        {combatant}
        visibility={battle.encounter.visibility}
        active={combatant.id === battle.active?.id}
        {campaignId}
        portrait={portraitOf(combatant)}
        {effects}
        {nameOf}
        distanceFt={cardDistanceFt(combatant, pc)}
      />
    {/each}
  </div>
</section>

<section>
  <h2 class="section-title">Enemies</h2>
  {#if foes.length === 0 && markers.length === 0}
    <p class="empty">No one left standing against you.</p>
  {:else}
    <div class="cards">
      {#each foes as combatant (combatant.id)}
        <CombatantCard
          {combatant}
          visibility={battle.encounter.visibility}
          active={combatant.id === battle.active?.id}
          {campaignId}
          portrait={portraitOf(combatant)}
          {effects}
          {nameOf}
          distanceFt={cardDistanceFt(combatant, pc)}
        />
      {/each}
      {#each markers as marker (marker.id)}
        <div class="unseen-foe">
          <span class="name">{strings.battle.unseen.name}</span>
          <span class="muted">{strings.battle.unseen.card}</span>
        </div>
      {/each}
    </div>
  {/if}
</section>

{#if !closing && (!byWindow || (turn.actor && listed.length > 0))}
<section>
  <h2 class="section-title">What can I do</h2>
  {#if active && active.team === 'party' && listed.length > 0}
    <ul class="actions">
      {#each listed as action (action.id)}
        {@const said = splitHint(action.hint)}
        <li>
          <span class="what"><Help k={actionHelpKey(action.id)} text={action.label} /></span>
          <span class="muted">
            {said.hint}
            {#if said.caveat}
              <span class="caveat"><Help k="weapon_proficiency" text={said.caveat} /></span>
            {/if}
            {#if action.needs?.gap}<span class="gap">{action.needs.gap}</span>{/if}
          </span>
        </li>
      {/each}
    </ul>
    {#if !byWindow}<p class="label ask">{strings.battle.pickOne}</p>{/if}
  {:else if battle.active && isUnseenTurn(battle)}
    <p class="empty">{strings.battle.turn.waitingUnseen}</p>
  {:else if battle.active}
    <p class="empty">Waiting for {battle.active.name}…</p>
  {:else}
    <p class="empty">No one is up.</p>
  {/if}
</section>
{/if}

<FightLog {log} combatants={battle.combatants} {totals} />

<style>
  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.4rem;
  }

  .undo {
    text-transform: none;
    letter-spacing: 0.04em;
  }

  .undo.go {
    color: var(--accent);
    border-color: var(--accent);
  }

  .note {
    font-size: var(--t-13);
  }

  .cards {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(15rem, 1fr));
    gap: 0.5rem;
  }

  .actions {
    list-style: none;
    margin: 0;
    padding: 0;
  }

  .actions li {
    display: grid;
    grid-template-columns: minmax(6rem, auto) 1fr;
    gap: 0.5rem;
    align-items: baseline;
    font-size: var(--t-13);
    padding: 0.15rem 0;
    border-bottom: 1px solid var(--rule);
  }

  .what {
    font-weight: 500;
  }

  .unseen-foe {
    display: grid;
    gap: 0.15rem;
    padding: 0.45rem 0.55rem;
    border: 1px dashed var(--line-strong);
    border-radius: 4px;
    background: var(--surface);
    font-size: var(--t-13);
  }

  .unseen-foe .name {
    font-weight: 600;
  }

  .gap {
    display: block;
    font-style: italic;
  }

  /* "Not proficient: no proficiency bonus." sits quieter than the rest of the hint. */
  .caveat {
    color: var(--ink-faint);
  }

  .ask {
    margin: 0.4rem 0 0;
    text-transform: none;
    letter-spacing: 0;
  }
</style>
