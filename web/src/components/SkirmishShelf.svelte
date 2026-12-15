<script lang="ts">
  import { deleteCampaign } from '../lib/api';
  import {
    abandonSkirmish,
    recordWords,
    rematchSkirmish,
    type Battlefield,
    type FightRecord,
    type SkirmishItem,
  } from '../lib/skirmish';
  import { strings } from '../shell/strings';

  let {
    skirmishes,
    onopen,
    onchanged,
  }: {
    /** Newest first, as the server lists them. */
    skirmishes: SkirmishItem[];
    /** Opens a save's fight by its campaign id. */
    onopen: (campaignId: number) => void;
    /** A save was left or deleted: list them again. */
    onchanged: () => void | Promise<void>;
  } = $props();

  const words = strings.skirmish.shelf;
  const id = $props.id();
  const pick = strings.skirmish.pick;
  const recordText = strings.skirmish.record;

  /** The one in-place question open on the shelf, if any. */
  let asking = $state<{ id: number; what: 'leave' | 'delete' } | null>(null);
  let busy = $state<number | null>(null);
  let problem = $state<{ id: number; text: string } | null>(null);

  const TONES: Record<NonNullable<FightRecord['outcome']>, string> = { victory: 'good', defeat: 'bad', retreat: 'warn', other: '' };

  function when(iso: string): string {
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? iso : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  }

  function ask(id: number, what: 'leave' | 'delete'): void {
    asking = asking?.id === id && asking.what === what ? null : { id, what };
    problem = null;
  }

  /** Runs one action for one save; a refusal stays on that save, in the server's words. */
  async function run(id: number, action: () => Promise<unknown>): Promise<void> {
    busy = id;
    problem = null;
    try {
      await action();
      asking = null;
    } catch (error) {
      problem = { id, text: error instanceof Error ? error.message : String(error) };
    } finally {
      busy = null;
    }
  }

  const leave = (item: SkirmishItem) => run(item.id, () => abandonSkirmish(item.id).then(() => onchanged()));
  const remove = (item: SkirmishItem) => run(item.id, () => deleteCampaign(item.campaign_id).then(() => onchanged()));
  const again = (item: SkirmishItem, field: Battlefield) =>
    run(item.id, () => rematchSkirmish(item.id, field).then((launched) => onopen(launched.campaign_id)));
</script>

<section class="shelf" aria-labelledby="{id}-heading">
  <h2 id="{id}-heading" class="section-title">{words.heading}</h2>
  {#if skirmishes.length === 0}
    <p class="empty prose">{words.empty}</p>
  {:else}
    <ul class="list">
      {#each skirmishes as item (item.id)}
        {@const running = item.state === 'running'}
        {@const record = item.record ? recordWords(item.record) : null}
        <li class="saved">
          <div class="head">
            <h3 class="title">{item.title}</h3>
            {#if running}
              <span class="chip accent">{words.running}</span>
            {:else if record}
              <span class="chip {TONES[item.record?.outcome ?? 'other']}">{record.outcome}</span>
            {/if}
            <span class="when muted">{words.started(when(item.created_at))}</span>
          </div>
          <p class="line"><span class="label">{pick.party}</span> <span>{item.party}</span></p>
          <p class="line">
            <span class="label">{pick.foes}</span> <span>{item.foes}</span>
            {#if item.custom_foes}<span class="chip">{words.custom}</span>{/if}
          </p>

          {#if !running}
            {#if record}
              <div class="record" role="group" aria-label={recordText.label}>
                <p class="facts">
                  <span class="num">{record.rounds}</span>
                  <span>{record.biggest}</span>
                  <span>{record.dropped}</span>
                </p>
                <table>
                  <thead>
                    <tr>
                      <th scope="col">{recordText.who}</th>
                      <th scope="col" class="n">{recordText.dealt}</th>
                      <th scope="col" class="n">{recordText.taken}</th>
                      {#if record.healing}<th scope="col" class="n">{recordText.healed}</th>{/if}
                    </tr>
                  </thead>
                  {#each record.sides as side (side.team)}
                    <tbody>
                      <tr class="side">
                        <th scope="colgroup" colspan={record.healing ? 4 : 3}>{side.label}</th>
                      </tr>
                      {#each side.rows as combatant (combatant.id)}
                        <tr>
                          <th scope="row" class="who">
                            {combatant.name}{#if !combatant.alive}<span class="down">({recordText.down})</span>{/if}
                          </th>
                          <td class="n num">{combatant.damage_dealt}</td>
                          <td class="n num">{combatant.damage_taken}</td>
                          {#if record.healing}<td class="n num">{combatant.healed}</td>{/if}
                        </tr>
                      {/each}
                    </tbody>
                  {/each}
                </table>
              </div>
            {:else}
              <p class="empty">{recordText.noRecord}</p>
            {/if}
          {/if}

          <div class="actions">
            {#if running}
              <button type="button" class="primary" disabled={busy === item.id} onclick={() => onopen(item.campaign_id)}>{words.open}</button>
              <button
                type="button"
                class="quiet"
                aria-expanded={asking?.id === item.id && asking.what === 'leave'}
                disabled={busy === item.id}
                onclick={() => ask(item.id, 'leave')}
              >
                {words.leave}
              </button>
            {:else}
              <span class="again" role="group" aria-label={words.again}>
                <span class="label">{words.again}</span>
                <button type="button" class="primary" disabled={busy === item.id} onclick={() => again(item, 'same')}>{words.sameField}</button>
                <button type="button" disabled={busy === item.id} onclick={() => again(item, 'new')}>{words.newField}</button>
              </span>
              <button
                type="button"
                class="quiet danger"
                aria-expanded={asking?.id === item.id && asking.what === 'delete'}
                disabled={busy === item.id}
                onclick={() => ask(item.id, 'delete')}
              >
                {words.delete}
              </button>
            {/if}
          </div>
          {#if !running}<p class="hint muted">{words.againHint}</p>{/if}

          {#if asking?.id === item.id}
            <div class="confirm">
              {#if asking.what === 'leave'}
                <p class="muted">{words.leaveAsk}</p>
                <button type="button" class="danger" disabled={busy === item.id} onclick={() => leave(item)}>{words.leaveConfirm}</button>
                <button type="button" onclick={() => ask(item.id, 'leave')}>{words.keep}</button>
              {:else}
                <p class="muted">{words.deleteAsk}</p>
                <button type="button" class="danger" disabled={busy === item.id} onclick={() => remove(item)}>{words.delete}</button>
                <button type="button" onclick={() => ask(item.id, 'delete')}>{words.cancel}</button>
              {/if}
            </div>
          {/if}
          {#if problem?.id === item.id}<p class="why" role="alert">{problem.text}</p>{/if}
        </li>
      {/each}
    </ul>
  {/if}
</section>

<style>
  .shelf {
    min-width: 0;
  }

  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }

  .list {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 30rem), 1fr));
    align-items: start;
    gap: 0.8rem;
  }

  .saved {
    display: grid;
    align-content: start;
    gap: 0.35rem;
    padding: 0.7rem 0.8rem;
    background: var(--surface);
    border: 1px solid var(--rule);
    min-width: 0;
  }

  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.3rem 0.6rem;
  }

  .title {
    font-family: var(--font-display);
    font-size: var(--t-18);
    color: var(--accent);
    overflow-wrap: anywhere;
  }

  .when {
    font-size: var(--t-12);
  }

  .line {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.2rem 0.5rem;
    margin: 0;
    font-size: var(--t-13);
    overflow-wrap: anywhere;
  }

  .line > span:not(.label, .chip) {
    min-width: 0;
    flex: 1 1 12rem;
  }

  .record {
    display: grid;
    gap: 0.35rem;
    padding: 0.5rem 0.6rem;
    background: var(--surface-2);
    border: 1px solid var(--rule);
    border-left: 3px solid var(--accent);
    min-width: 0;
  }

  .facts {
    display: flex;
    flex-wrap: wrap;
    gap: 0.2rem 1rem;
    margin: 0;
    font-size: var(--t-13);
    overflow-wrap: anywhere;
  }

  table {
    border-collapse: collapse;
    font-size: var(--t-13);
    width: 100%;
    max-width: 34rem;
  }

  th,
  td {
    padding: 0.1rem 0.5rem 0.1rem 0;
    text-align: left;
    vertical-align: baseline;
  }

  thead th {
    font-family: var(--font-mono);
    font-size: var(--t-12);
    font-weight: 400;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--ink-muted);
    border-bottom: 1px solid var(--rule);
  }

  .side th {
    padding-top: 0.35rem;
    font-weight: 600;
    color: var(--ink);
  }

  .who {
    font-weight: 400;
    overflow-wrap: anywhere;
  }

  .down {
    margin-left: 0.3em;
    color: var(--ink-muted);
    font-style: italic;
  }

  .n {
    text-align: right;
    width: 4.5rem;
  }

  .actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem 0.8rem;
    margin-top: 0.2rem;
  }

  .again {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.4rem;
  }

  .primary {
    color: var(--accent);
    border-color: var(--accent);
  }

  .quiet {
    color: var(--ink-muted);
  }

  .danger:hover {
    color: var(--bad);
    border-color: var(--bad);
  }

  button:disabled {
    cursor: wait;
  }

  .hint {
    margin: 0;
    font-size: var(--t-12);
  }

  .confirm {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
  }

  .confirm p {
    flex-basis: 100%;
    margin: 0;
    font-size: var(--t-13);
  }

  .why {
    margin: 0;
    padding: 0.3rem 0.5rem;
    font-size: var(--t-13);
    color: var(--bad);
    border-left: 3px solid var(--bad);
    background: var(--surface-raised);
  }

  .empty {
    margin: 0;
  }
</style>
