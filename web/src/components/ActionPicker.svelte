<script lang="ts">
  import { tick, untrack } from 'svelte';
  import { nameList } from '../lib/act';
  import {
    activeMapField,
    canSend,
    isFilled,
    missingFields,
    optionPicked,
    pickedCreatures,
    showingFields,
    type NeedField,
  } from '../lib/needs';
  import type { TurnController } from '../lib/turn.svelte';
  import { markersOf, targetName } from '../lib/unseen';
  import { strings } from '../shell/strings';

  let { turn }: { turn: TurnController } = $props();

  const words = strings.picker;
  const headId = $props.id();

  const open = $derived(turn.picker);
  const skip = $derived(turn.quickSkip);
  const fields = $derived(open ? showingFields(open.needs, open.picks).filter((field) => !skip.includes(field.field)) : []);
  const missing = $derived(open ? missingFields(open.needs, open.picks, skip) : []);
  const ready = $derived(open !== null && !open.quick && canSend(open.needs, open.picks));
  const aiming = $derived(open && !open.quick ? activeMapField(open.needs, open.picks, open.aimed) : null);
  const nameOf = (id: number): string => (turn.battle ? targetName(turn.battle, id) : `#${id}`);
  const cellOf = (id: number) => {
    const battle = turn.battle;
    if (!battle) return null;
    return battle.combatants.find((c) => c.id === id) ?? markersOf(battle).find((m) => m.id === id) ?? null;
  };

  /** What the picker says politely as the picks change. */
  const status = $derived(
    !open ? '' : missing.length > 0 ? words.missing(nameList(missing.map((f) => f.label))) : open.quick ? words.readyAttack : words.ready,
  );

  let panel = $state<HTMLElement | null>(null);
  let doIt = $state<HTMLButtonElement | null>(null);

  /** A picker that opens takes the keyboard, so Tab walks its ringed creatures and Space picks; one open on mount takes nothing. */
  let shownId = untrack(() => (turn.picker && !turn.picker.quick ? turn.picker.id : null));
  $effect(() => {
    const id = open && !open.quick ? open.id : null;
    if (id !== null && id !== shownId) void tick().then(() => panel?.focus({ preventScroll: true }));
    shownId = id;
  });

  let focusSeen = untrack(() => turn.doItFocus);
  $effect(() => {
    const bump = turn.doItFocus;
    if (bump !== focusSeen) void tick().then(() => doIt?.focus());
    focusSeen = bump;
  });

  const heading = $derived(open ? (open.quick ? words.attackLabel(open.label) : words.label(open.label)) : '');

  function pointWords(field: Extract<NeedField, { kind: 'point' }>): string[] {
    const lines: string[] = [];
    if (field.range_ft !== null) lines.push(words.range(field.range_ft));
    if (field.area) lines.push(words.area[field.area.shape](field.area.size_ft));
    return lines;
  }

  function numberInput(field: string, value: string): void {
    const n = Number(value);
    turn.setPick(field, value.trim() === '' || !Number.isFinite(n) ? null : { kind: 'number', value: n });
  }

  const textOf = (field: string): string => {
    const pick = open?.picks[field];
    return pick?.kind === 'text' ? pick.value : '';
  };
  const numberOf = (field: string): string => {
    const pick = open?.picks[field];
    return pick?.kind === 'number' ? String(pick.value) : '';
  };
  const toggled = (field: string): boolean => {
    const pick = open?.picks[field];
    return pick?.kind === 'toggle' && pick.on;
  };
  const pointOf = (field: string) => {
    const pick = open?.picks[field];
    return pick?.kind === 'point' ? pick.at : null;
  };
</script>

{#if open}
  <section class="picker" class:quick={open.quick} aria-labelledby={headId} tabindex="-1" bind:this={panel}>
    <div class="top">
      <h3 id={headId} class="head">{heading}</h3>
      <p class="status" aria-live="polite">{status}</p>
    </div>

    <div class="fields">
      {#each fields as field (field.field)}
        {@const filled = isFilled(field, open.picks)}
        {#if field.kind === 'toggle'}
          <!-- A switch is its own label: no box around it repeating the words. -->
          <label class="field toggle" class:filled>
            <input type="checkbox" checked={toggled(field.field)} onchange={(event) => turn.setPick(field.field, { kind: 'toggle', on: event.currentTarget.checked })} />
            <span class="name">{field.label}</span>
            <span class="tag">{field.required ? words.needed : words.optional}</span>
          </label>
        {:else}
        <fieldset class="field" class:aimed={aiming?.field === field.field} class:filled>
          <legend>
            <span class="name">{field.label}</span>
            <span class="tag">{field.required ? words.needed : words.optional}</span>
          </legend>

          {#if field.kind === 'creature' || field.kind === 'creatures'}
            {@const chosen = pickedCreatures(open.picks, field.field)}
            <p class="hint">{field.kind === 'creature' ? words.creatureHint : words.creaturesHint(field.min, field.max)}</p>
            {#if field.kind === 'creatures'}<p class="count num">{words.picked(chosen.length, field.max)}</p>{/if}
            {#if field.candidates.length === 0}
              <p class="hint">{words.nobody}</p>
            {:else}
              <div class="options" role="group" aria-label={field.label}>
                {#each field.candidates as id (id)}
                  <button
                    type="button"
                    class="option"
                    class:keyed={open.keyed === id && aiming?.field === field.field}
                    aria-pressed={chosen.includes(id)}
                    onclick={() => turn.pickCreature(field.field, id)}>{nameOf(id)}</button
                  >
                {/each}
              </div>
            {/if}
          {:else if field.kind === 'point'}
            {@const at = pointOf(field.field)}
            <p class="hint">{words.pointHint}</p>
            <p class="facts">
              <span class="num picked-cell">{at ? words.pointAt(at.x, at.y) : words.pointNone}</span>
              {#each pointWords(field) as line, i (i)}<span>{line}</span>{/each}
            </p>
            {#if field.area}<p class="hint">{words.areaGuide}</p>{/if}
            {#if field.in_range.length > 0}
              <div class="options" role="group" aria-label={words.aimAt}>
                <span class="small">{words.aimAt}</span>
                {#each field.in_range as id (id)}
                  {@const who = cellOf(id)}
                  {#if who}
                    <button
                      type="button"
                      class="option"
                      class:keyed={open.keyed === id && aiming?.field === field.field}
                      aria-pressed={at !== null && at.x === who.x && at.y === who.y}
                      onclick={() => turn.setPick(field.field, { kind: 'point', at: { x: who.x, y: who.y } })}>{nameOf(id)}</button
                    >
                  {/if}
                {/each}
              </div>
            {/if}
          {:else if field.kind === 'choice'}
            {#if field.multiple !== null}<p class="hint">{words.upTo(field.multiple)}</p>{/if}
            <div class="options" role="group" aria-label={field.label}>
              {#each field.options as option, i (i)}
                <button type="button" class="option" aria-pressed={optionPicked(open.picks, field.field, i)} onclick={() => turn.pickOption(field.field, i)}>
                  <span>{option.label}</span>
                  {#if option.detail}<span class="detail">{option.detail}</span>{/if}
                </button>
              {/each}
            </div>
          {:else if field.kind === 'number'}
            <input
              class="num-in num"
              type="number"
              min={field.min}
              max={field.max}
              step="1"
              aria-label={field.label}
              value={numberOf(field.field)}
              oninput={(event) => numberInput(field.field, event.currentTarget.value)}
            />
          {:else if field.kind === 'text'}
            <input
              class="text-in"
              type="text"
              aria-label={field.label}
              placeholder={field.placeholder}
              value={textOf(field.field)}
              oninput={(event) => turn.setPick(field.field, { kind: 'text', value: event.currentTarget.value })}
            />
          {/if}

          {#if !open.quick && (field.kind === 'creature' || field.kind === 'creatures' || field.kind === 'point')}
            <button type="button" class="aim" aria-pressed={open.aimed === field.field} onclick={() => turn.aimWith(field.field)}>
              {aiming?.field === field.field ? words.aiming : words.onMap}
            </button>
          {/if}
        </fieldset>
        {/if}
      {/each}
    </div>

    {#if open.error}<p class="error" role="status">{open.error}</p>{/if}

    <div class="foot">
      {#if !open.quick}
        <button type="button" class="go" bind:this={doIt} disabled={!ready} onclick={() => void turn.sendPicker()}>{words.doIt}</button>
      {/if}
      <button type="button" onclick={() => turn.closePicker()}>{words.cancel}</button>
    </div>
  </section>
{/if}

<style>
  .picker {
    display: grid;
    gap: 0.5rem;
    padding: 0.55rem 0.65rem;
    background: var(--surface);
    border: 1px solid var(--line);
    border-left: 3px solid var(--accent);
    border-radius: 6px;
    min-width: 0;
  }

  .picker:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: 2px;
  }

  .top {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.2rem 0.9rem;
  }

  .head {
    margin: 0;
    font-size: var(--t-15);
    font-weight: 600;
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .status {
    margin: 0;
    font-size: var(--t-13);
    color: var(--ink-2);
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .fields {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 17rem), 1fr));
    gap: 0.5rem;
  }

  .field {
    display: grid;
    align-content: start;
    gap: 0.3rem;
    margin: 0;
    padding: 0.35rem 0.5rem 0.5rem;
    min-width: 0;
    border: 1px solid var(--line);
    border-radius: 4px;
  }

  /* The field the map fills now: a thicker edge, and the button beside it says so in words. */
  .field.aimed {
    border-color: var(--accent);
    border-width: 2px;
  }

  legend {
    display: flex;
    flex-wrap: wrap;
    gap: 0.1rem 0.5rem;
    padding: 0 0.25rem;
    max-width: 100%;
  }

  legend .name {
    font-weight: 600;
    overflow-wrap: anywhere;
  }

  .tag,
  .hint,
  .count,
  .small {
    font-size: var(--t-12);
    color: var(--ink-2);
  }

  .hint,
  .count,
  .facts {
    margin: 0;
    overflow-wrap: anywhere;
  }

  .facts {
    display: flex;
    flex-wrap: wrap;
    gap: 0.1rem 0.7rem;
    font-size: var(--t-13);
  }

  .options {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.3rem;
    min-width: 0;
  }

  button {
    min-height: 2rem;
    max-width: 100%;
    border-radius: 4px;
    background: var(--surface);
    overflow-wrap: anywhere;
    text-align: center;
  }

  .option {
    display: inline-flex;
    flex-direction: column;
    align-items: flex-start;
    text-align: left;
    padding: 0.2rem 0.5rem;
  }

  .option .detail {
    font-size: var(--t-12);
    color: var(--ink-2);
  }

  /* Picked: filled and heavier, with the pressed state said to assistive technology; colour is never the only sign. */
  .option[aria-pressed='true'] {
    color: var(--on-accent);
    background: var(--accent);
    border-color: var(--accent);
    font-weight: 600;
  }

  .option[aria-pressed='true'] .detail {
    color: var(--on-accent);
  }

  .option.keyed {
    outline: 2px dashed var(--ink);
    outline-offset: 1px;
  }

  .aim {
    justify-self: start;
    font-size: var(--t-13);
  }

  .aim[aria-pressed='true'] {
    border-color: var(--accent);
    border-width: 2px;
    font-weight: 600;
  }

  .field.toggle {
    display: flex;
    align-items: flex-start;
    gap: 0.4rem;
    padding: 0.5rem;
    overflow-wrap: anywhere;
    cursor: pointer;
  }

  .field.toggle .name {
    font-weight: 600;
    min-width: 0;
  }

  .field.toggle input {
    margin-top: 0.2rem;
  }

  .num-in {
    width: 6rem;
  }

  .text-in {
    width: 100%;
    min-width: 0;
  }

  .error {
    margin: 0;
    font-size: var(--t-13);
    font-weight: 600;
    color: var(--bad);
    overflow-wrap: anywhere;
  }

  .foot {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
  }

  .go {
    color: var(--accent);
    border-color: var(--accent);
    font-weight: 600;
  }

  button:disabled {
    cursor: not-allowed;
    opacity: 0.55;
  }

  @media (prefers-reduced-motion: no-preference) {
    .option {
      transition: background-color 120ms ease-out;
    }
  }
</style>
