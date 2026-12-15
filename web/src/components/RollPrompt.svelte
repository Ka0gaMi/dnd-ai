<script lang="ts">
  import { ApiError, boostRoll, inspireRoll, previewRoll, resolveRoll } from '../lib/api';
  import {
    awaitingPlayer,
    editedTotal,
    hasUnknownBonus,
    modifierBreakdown,
    modifierText,
    outcomeShown,
    rollLabel,
    rollTimer,
    type RollPromptStore,
  } from '../lib/rollprompt.svelte';
  import { groupDice, isD20, rollChips } from '../lib/store.svelte';
  import { strings } from '../shell/strings';
  import type { DcDisclosure } from '../lib/settings';
  import type { Die } from '../lib/types';
  import CardFrame from '../shell/CardFrame.svelte';
  import Help from './Help.svelte';

  let {
    prompt,
    cheat,
    inspiration = false,
    dcDisclosure = 'hidden',
    timeoutS,
    onresolved,
  }: {
    prompt: RollPromptStore;
    cheat: boolean;
    /** The player is holding Heroic Inspiration: a d20 they have seen can be rerolled with it. */
    inspiration?: boolean;
    /** Whether the DC chip is shown; the server also drops the DC when it is hidden. */
    dcDisclosure?: DcDisclosure;
    /** The campaign's setting, used only for a card from an older server that carries no `timeout_s` of its own. */
    timeoutS: number;
    onresolved: () => void;
  } = $props();

  /** How long the result stays on the card before it collapses into the ledger. */
  const SHOW_MS = 2000;

  const words = strings.roll;
  /** Ties the dice boxes in the body to the Accept button in the actions. */
  const formId = $props.id();

  let now = $state(Date.now());

  const roll = $derived(prompt.current);
  const result = $derived(prompt.result);
  /** Null when the card has no time limit: then there is no clock and no talk of time running out. */
  const left = $derived(roll ? rollTimer(roll, timeoutS, now) : null);
  const chips = $derived(
    result
      ? rollChips({
          key: '',
          purpose: result.purpose,
          expr: result.expr,
          groups: result.groups,
          total: result.total,
          dc: result.dc,
          outcome: result.outcome,
          natural: result.natural,
          overridden: false,
          ts: '',
        })
      : null,
  );

  const dropped = (die: Die): boolean => die.modifiers.some((m) => m.startsWith('drop'));

  /** What this card is for, in the server's own words, and the dice the player may set on it. */
  const label = $derived(roll ? rollLabel(roll, prompt.context) : null);
  const dice = $derived(prompt.editableDice);
  const modifier = $derived(roll ? modifierText(roll.expr) : '');
  /** The sheet parts behind a composed modifier, or null for a loose roll the DM typed out. */
  const breakdown = $derived(roll ? modifierBreakdown(roll.modifier_parts) : null);
  const boosts = $derived(roll?.boosts_available ?? []);
  /** A d20 test the player may buy a second roll of; damage is never one. */
  const inspirable = $derived(Boolean(roll) && inspiration && isD20(roll!.expr) && roll!.roll_type !== 'damage');
  const typedTotal = $derived(roll ? editedTotal(roll.expr, prompt.edit) : null);
  /** Whether this result may say how it went: not on a preview the player only holds to decide on a reroll. */
  const tellsOutcome = $derived(outcomeShown(prompt.phase, cheat, dcDisclosure));

  function handle(problem: unknown): void {
    if (problem instanceof ApiError && problem.status === 409) {
      // The timeout or the DM got there first: the ledger already has the answer.
      prompt.resolvedElsewhere();
      onresolved();
      return;
    }
    prompt.fail(problem instanceof Error ? problem.message : String(problem));
  }

  async function rollIt(): Promise<void> {
    const current = prompt.current;
    if (!current || prompt.busy) return;
    prompt.start();
    try {
      // Cheat mode edits it, inspiration rerolls it: either way the player sees it before it stands.
      if (cheat || inspirable) prompt.showPreview(await previewRoll(current.id));
      else prompt.showResult(await resolveRoll(current.id));
    } catch (problem) {
      handle(problem);
    }
  }

  /** Homebrew boosts can only be chosen while the roll is still waiting for its first result. */
  async function chooseBoost(boostId: string): Promise<void> {
    const current = prompt.current;
    if (!current || prompt.phase !== 'waiting' || prompt.busy || current.boosts_chosen?.includes(boostId)) return;
    prompt.start();
    try {
      prompt.boosted(await boostRoll(current.id, boostId));
    } catch (problem) {
      handle(problem);
    }
  }

  /** Accepts the previewed roll as it stands. */
  async function accept(): Promise<void> {
    const current = prompt.current;
    if (!current || prompt.busy) return;
    prompt.start();
    try {
      prompt.showResult(await resolveRoll(current.id));
    } catch (problem) {
      handle(problem);
    }
  }

  /** The 2024 rule: spend the star, take the second d20 whatever it says. */
  async function useInspiration(): Promise<void> {
    const current = prompt.current;
    if (!current || prompt.busy) return;
    prompt.start();
    try {
      prompt.showResult(await inspireRoll(current.id));
    } catch (problem) {
      handle(problem);
    }
  }

  /** Cheat mode sets the dice themselves; the modifiers stay as the expression wrote them. */
  async function acceptEdited(): Promise<void> {
    const current = prompt.current;
    if (!current || prompt.busy) return;
    if (typedTotal === null) {
      prompt.fail(words.setEveryDie(dice));
      return;
    }
    prompt.start();
    try {
      prompt.showResult(await resolveRoll(current.id, { dice: prompt.edit.map((typed) => Number(typed.trim())) }));
    } catch (problem) {
      handle(problem);
    }
  }

  // The clock runs in every phase that still awaits the player, so the head never freezes mid-countdown.
  $effect(() => {
    if (!roll || !awaitingPlayer(prompt.phase) || rollTimer(roll, timeoutS, Date.now()) === null) return;
    const waiting = roll;
    const tick = (): void => {
      now = Date.now();
      // Out of time: the server rolled it itself, so the card says so and steps aside.
      if (rollTimer(waiting, timeoutS, now) === 0) prompt.resolvedElsewhere();
    };
    const timer = setInterval(tick, 1000);
    now = Date.now();
    return () => clearInterval(timer);
  });

  $effect(() => {
    if (prompt.phase !== 'resolved') return;
    const timer = setTimeout(() => {
      prompt.dismiss();
      onresolved();
    }, SHOW_MS);
    return () => clearTimeout(timer);
  });
</script>

{#if roll}
  {#snippet odds()}
    {#if breakdown}
      <span class="expr num"><Help text={roll.expr} help={{ title: words.modifier(modifier), text: breakdown }} /></span>
    {:else}
      <span class="expr num">{roll.expr}</span>
    {/if}
    {#if dcDisclosure === 'shown' && roll.dc !== null}<span class="chip">{words.target(roll.roll_type === 'attack', roll.dc)}</span>{/if}
    {#if label}
      <span class="chip" class:accent={prompt.context !== null}>{label}</span>
    {/if}
    {#if roll.advantage !== 'none'}<span class="chip accent">{roll.advantage}</span>{/if}
  {/snippet}

  {#snippet more()}
    {#if result}
      <div class="result">
        <span class="dice">
          {#each result.groups as group, g (g)}
            {#each groupDice(group) as die, d (d)}
              <span
                class="die num"
                class:crit={g === 0 && isD20(result.expr) && die.value === 20}
                class:fumble={g === 0 && isD20(result.expr) && die.value === 1}
                class:dropped={dropped(die)}
              >
                {die.value}
              </span>
            {/each}
          {/each}
        </span>
        <span class="total num">{result.total}</span>
        {#if chips && chips.natural !== null}
          <span class="chip" class:accent={chips.natural === 20} class:bad={chips.natural === 1}>
            {words.natural(chips.natural)}
          </span>
        {/if}
        {#if chips?.outcome && tellsOutcome}<span class="chip {chips.outcome.tone}">{chips.outcome.label}</span>{/if}
        {#if prompt.phase === 'preview'}<span class="label">{words.notSent}</span>{/if}
      </div>
    {/if}

    {#if prompt.note}<p class="muted note">{prompt.note}</p>{/if}
    {#if prompt.error}<p class="chip bad">{prompt.error}</p>{/if}

    {#if prompt.phase === 'waiting' && boosts.length > 0}
      <div class="boosts" aria-label={words.boosts}>
        {#each boosts as boost (boost.id)}
          {@const chosen = roll.boosts_chosen?.includes(boost.id) ?? false}
          <button
            type="button"
            class="boost"
            class:chosen
            aria-pressed={chosen}
            disabled={prompt.busy || chosen}
            onclick={() => chooseBoost(boost.id)}
          >
            <span>{boost.name}</span>
            <span class="boost-description">{boost.describe}</span>
            <span class="num">{words.usesLeft(boost.uses_left)}</span>
          </button>
        {/each}
      </div>
    {/if}

    {#if prompt.phase === 'editing'}
      <form
        id={formId}
        class="edit"
        onsubmit={(event) => {
          event.preventDefault();
          acceptEdited();
        }}
      >
        <span class="label">{words.dice}</span>
        {#each dice as sides, index (index)}
          <input
            type="number"
            min="1"
            max={sides}
            aria-label={words.die(sides)}
            value={prompt.edit[index] ?? ''}
            oninput={(event) => (prompt.edit[index] = event.currentTarget.value)}
          />
        {/each}
        {#if modifier}
          <span class="num">
            {#if breakdown}
              <Help text={modifier} help={{ title: words.modifier(modifier), text: breakdown }} />
            {:else}
              {modifier}
            {/if}
          </span>
        {/if}
        <span class="num">{hasUnknownBonus(roll.expr) ? words.totalUnknown(typedTotal) : words.total(typedTotal)}</span>
      </form>
    {/if}
  {/snippet}

  {#snippet actions()}
    {#if prompt.phase === 'editing'}
      <div class="edit-actions">
        <button type="submit" form={formId} class="go" disabled={prompt.busy || typedTotal === null}>{words.accept}</button>
        <button type="button" onclick={() => (result ? prompt.showPreview(result) : prompt.dismiss())}>{words.cancel}</button>
      </div>
    {:else if prompt.phase === 'preview'}
      <div class="buttons">
        <button type="button" class="go" disabled={prompt.busy} onclick={accept}>{words.accept}</button>
        {#if inspirable}
          <button type="button" disabled={prompt.busy} onclick={useInspiration}>
            {words.inspire} <span aria-hidden="true">{words.star}</span>
          </button>
        {/if}
        {#if cheat}
          <button type="button" disabled={prompt.busy} onclick={() => prompt.editResult()}>{words.change}</button>
        {/if}
      </div>
    {:else if prompt.phase === 'waiting'}
      <div class="buttons">
        <button type="button" class="go" disabled={prompt.busy} onclick={rollIt}>{words.roll}</button>
        {#if cheat}
          <button type="button" disabled={prompt.busy} onclick={() => prompt.editResult()}>{words.setResult}</button>
        {/if}
      </div>
    {/if}
  {/snippet}

  {#snippet why()}
    <p class="muted note">{roll.dice_notes?.join(' · ')}</p>
  {/snippet}

  <section class="prompt">
    <CardFrame
      kind={words.heading}
      enter
      seconds={awaitingPlayer(prompt.phase) && left !== null ? left : null}
      what={roll.purpose}
      {odds}
      body={result || prompt.note || prompt.error || prompt.phase === 'editing' || (prompt.phase === 'waiting' && boosts.length > 0) ? more : undefined}
      actions={awaitingPlayer(prompt.phase) ? actions : undefined}
      why={roll.dice_notes?.length ? why : undefined}
    />
  </section>
{/if}

<style>
  .expr {
    font-size: var(--t-13);
    color: var(--ink-faint);
  }

  .result {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.4rem;
  }

  .dice {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem;
  }

  .die {
    min-width: 1.7rem;
    text-align: center;
    font-size: var(--t-13);
    padding: 0.05rem 0.25rem;
    border: 1px solid var(--rule);
    color: var(--ink-muted);
  }

  .die.crit {
    border-color: var(--accent);
    color: var(--accent);
    background: var(--accent-soft);
  }

  .die.fumble {
    border-color: var(--bad);
    color: var(--bad);
  }

  .die.dropped {
    color: var(--ink-faint);
    text-decoration: line-through;
  }

  .total {
    font-size: var(--t-36);
    font-weight: 600;
    line-height: 1;
  }

  .note {
    margin: 0.3rem 0 0;
    font-size: var(--t-13);
  }

  .edit,
  .boosts {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.4rem;
    margin-top: 0.3rem;
  }

  .boosts {
    align-items: stretch;
  }

  .boost {
    display: inline-flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.3rem;
    text-align: left;
  }

  .boost.chosen {
    color: var(--accent);
    border-color: var(--accent);
    background: var(--accent-soft);
  }

  .boost-description {
    color: var(--ink-muted);
  }

  .edit input {
    width: 4rem;
    font-family: var(--font-mono);
    font-size: var(--t-13);
    color: var(--ink);
    background: var(--surface);
    border: 1px solid var(--rule);
    padding: 0.1rem 0.3rem;
    margin-left: 0.3rem;
  }

  /* The first action is filled, so it reads as the one Enter presses without relying on colour alone. */
  .go {
    color: var(--on-accent);
    background: var(--accent);
    border-color: var(--accent);
    font-weight: 600;
  }

  .go:hover {
    color: var(--on-accent);
  }

  button:disabled {
    color: var(--ink-faint);
    background: none;
    border-color: var(--rule);
    cursor: not-allowed;
  }

  @media (prefers-reduced-motion: no-preference) {
    .die.crit {
      animation: brass-pulse 900ms ease-out 1;
    }

    @keyframes brass-pulse {
      0% {
        box-shadow: 0 0 0 0 var(--accent-soft);
      }
      35% {
        box-shadow: 0 0 10px 3px var(--accent-soft);
      }
      100% {
        box-shadow: 0 0 0 0 transparent;
      }
    }
  }
</style>
