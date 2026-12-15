<script lang="ts">
  import type { Snippet } from 'svelte';
  import { tick, untrack } from 'svelte';
  import ActionPicker from './ActionPicker.svelte';
  import { nudgeText, type TurnButton } from '../lib/act';
  import { STALL_MS } from '../lib/fallen';
  import type { TurnController } from '../lib/turn.svelte';
  import { isUnseenTurn } from '../lib/unseen';
  import { DOCK_HOLDS_KEYS, keySource, modalOpen } from '../shell/dock';
  import { strings } from '../shell/strings';

  let {
    turn,
    undo,
    keyless = false,
  }: {
    turn: TurnController;
    /** The fight's Undo, drawn by the battle panel that owns it. */
    undo?: Snippet;
    /** Mounted without the window's key handler, as each gallery entry is. */
    keyless?: boolean;
  } = $props();

  const words = strings.battle;
  const uid = $props.id();

  const actor = $derived(turn.actor);
  const shownActive = $derived(turn.battle?.active ?? null);
  const unseenTurn = $derived(turn.battle ? isUnseenTurn(turn.battle) : false);
  const sorted = $derived(turn.sorted);
  const locked = $derived(!turn.canAct);
  const economy = $derived(
    actor
      ? [
          { key: 'action', label: words.turn.economy.action, used: actor.action_used },
          { key: 'bonus', label: words.turn.economy.bonus, used: actor.bonus_used },
          { key: 'reaction', label: words.turn.economy.reaction, used: actor.reaction_used },
        ]
      : [],
  );

  /** Continue shows only once the fight has sat still a moment, so the pause between two steps never flashes it. */
  let stallShown = $state(false);
  $effect(() => {
    if (!turn.stalled) {
      stallShown = false;
      return;
    }
    const timer = setTimeout(() => (stallShown = true), STALL_MS);
    return () => clearTimeout(timer);
  });

  let attackRow = $state<HTMLElement | null>(null);
  let keepButton = $state<HTMLButtonElement | null>(null);

  /** A click on a foe with several attacks ready moves the keyboard to the attack buttons. */
  $effect(() => {
    if (turn.pickAttack === 0) return;
    attackRow?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  });

  /** The nudge replaces End turn in place, so the keyboard goes to its safe answer; one already open on mount takes nothing. */
  let nudgeWasOpen = untrack(() => turn.nudge !== null);
  $effect(() => {
    const open = turn.nudge !== null;
    if (open && !nudgeWasOpen) void tick().then(() => keepButton?.focus());
    nudgeWasOpen = open;
  });

  function onkeydown(event: KeyboardEvent): void {
    const target = event.target instanceof HTMLElement ? event.target : null;
    const handled = turn.onKey({
      key: event.key,
      shift: event.shiftKey,
      modified: event.ctrlKey || event.altKey || event.metaKey,
      repeat: event.repeat,
      source: keySource(target),
      modalOpen: modalOpen(document),
      dockWaiting: document.querySelector(DOCK_HOLDS_KEYS) !== null,
      inTurnBar: target?.closest('section.turnbar') != null,
    });
    if (handled) event.preventDefault();
  }
</script>

<svelte:window onkeydown={keyless ? undefined : onkeydown} />

<!-- data-busy marks a call in flight; not aria-busy, which would hold back the "Sending…" line said politely inside. -->
<section class="turnbar" aria-label={words.turn.label} data-busy={turn.busy ? '' : undefined}>
  <div class="head">
    {#if turn.watching}
      <span class="who">{shownActive ? (unseenTurn ? words.turn.watchingUnseen : words.turn.watchingShown(shownActive.name)) : words.turn.watching}</span>
    {:else if actor}
      <span class="who">{words.turn.whose(actor.name)}</span>
      <span class="num move">{words.turn.movement(actor.movement_left)}</span>
      <ul class="economy" aria-label={words.turn.economyLabel}>
        {#each economy as part (part.key)}
          <li class="chip" class:good={!part.used}>{part.label} · {part.used ? words.turn.used : words.turn.ready}</li>
        {/each}
      </ul>
    {:else if shownActive}
      <span class="who">{turn.beatsWaiting > 0 ? (unseenTurn ? words.turn.showingUnseen : words.turn.showing(shownActive.name)) : unseenTurn ? words.turn.waitingUnseen : words.turn.waiting(shownActive.name)}</span>
    {:else}
      <span class="who">{words.turn.nobody}</span>
    {/if}
    {#if turn.beatsWaiting > 0}
      <button type="button" class="skip" aria-label={words.turn.skipLabel} onclick={() => turn.skipBeats()}>{words.turn.skip}</button>
    {/if}
    {#if stallShown && turn.stalled && shownActive}
      <span class="stalled">{unseenTurn ? words.turn.stalledUnseen : words.turn.stalled(shownActive.name)}</span>
      <button type="button" class="skip" onclick={() => turn.resume()}>{words.turn.resume}</button>
    {/if}
    <button type="button" class="watch" aria-pressed={turn.watching} title={words.turn.watchLabel} aria-label={words.turn.watchLabel} onclick={() => void turn.setWatch(!turn.watching)}>
      {words.turn.watch}
    </button>
  </div>

  {#snippet actButton(button: TurnButton, attack: boolean, reasonId: string)}
    <button
      type="button"
      class="act"
      class:off={button.unavailable !== undefined}
      aria-pressed={attack ? turn.armed === button.name : undefined}
      aria-expanded={!attack && (button.needs?.fields.length ?? 0) > 0 ? turn.picker?.id === button.id : undefined}
      aria-disabled={button.unavailable !== undefined ? 'true' : undefined}
      aria-describedby={button.unavailable !== undefined ? reasonId : undefined}
      data-needs={button.needs ? [...new Set(button.needs.fields.filter((f) => f.required).map((f) => f.kind))].join(' ') : undefined}
      title={button.unavailable !== undefined ? words.turn.notAvailable(button.unavailable) : button.hint}
      onclick={() => (attack ? turn.arm(button.name) : void turn.choose(button))}>{button.text}</button
    >
    {#if button.unavailable !== undefined}<span id={reasonId} class="sr-only">{words.turn.notAvailable(button.unavailable)}</span>{/if}
  {/snippet}

  <div class="controls">
    {#if actor}
      <div class="groups">
        {#if sorted.attacks.length > 0}
          <div class="group" role="group" aria-label={words.turn.attacks} bind:this={attackRow}>
            <span class="label">{words.turn.attacks}</span>
            <div class="buttons">
              {#each sorted.attacks as attack, i (attack.id)}{@render actButton(attack, true, `${uid}-a${i}`)}{/each}
            </div>
          </div>
        {/if}
        {#each sorted.groups as group (group.key)}
          <div class="group" role="group" aria-label={group.label}>
            <span class="label">{group.label}</span>
            <div class="buttons">
              {#each group.buttons as button, i (button.id)}{@render actButton(button, false, `${uid}-${group.key}${i}`)}{/each}
            </div>
          </div>
        {/each}
      </div>
    {/if}
    <div class="end">
      {#if actor && turn.nudge}
        <div class="nudge" role="group" aria-label={words.turn.endTurn}>
          <span class="ask">{nudgeText(turn.nudge)}</span>
          <button type="button" class="go" disabled={locked} onclick={() => turn.endAnyway()}>{words.nudge.endAnyway}</button>
          <button type="button" bind:this={keepButton} onclick={() => turn.keepPlaying()}>{words.nudge.keepPlaying}</button>
          <label class="dont">
            <input type="checkbox" checked={turn.dontAsk} onchange={(event) => (turn.dontAsk = event.currentTarget.checked)} />
            {words.nudge.dontAsk}
          </label>
        </div>
      {:else if actor}
        <button type="button" class="go" disabled={locked} onclick={() => turn.endTurn()}>{words.turn.endTurn}</button>
      {/if}
      {#if !turn.watching}{@render undo?.()}{/if}
    </div>
  </div>

  <!-- Mounted with the turn, so a picker opened later takes the keyboard; it draws nothing while none is open. -->
  {#if actor}<ActionPicker {turn} />{/if}

  <div class="lines">
    <p class="status" aria-live="polite">{#each turn.statusLines as line, i (i)}<span class="line">{line}</span>{/each}</p>
    <p class="plan" aria-live="polite">{#each turn.planLines as line, i (i)}<span class="line" class:warn={line.warn}>{line.text}</span>{/each}</p>
    <p class="note" aria-live="polite">{turn.busy ? words.turn.sending : (turn.note ?? '')}</p>
  </div>

  <details class="keys">
    <summary>{words.keys.title}</summary>
    <dl>
      {#each words.keys.list as item (item.key)}
        <div><dt><kbd>{item.key}</kbd></dt><dd>{item.what}</dd></div>
      {/each}
    </dl>
  </details>
</section>

<style>
  .turnbar {
    display: grid;
    gap: 0.45rem;
    padding: 0.6rem 0.75rem;
    background: var(--surface-2);
    border: 1px solid var(--line);
    border-left: 3px solid var(--accent);
    border-radius: 6px;
  }

  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.35rem 0.9rem;
  }

  .who {
    font-weight: 600;
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .move {
    color: var(--ink-2);
    font-size: var(--t-13);
  }

  .economy {
    display: flex;
    flex-wrap: wrap;
    gap: 0.3rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .controls {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    gap: 0.5rem 1.2rem;
  }

  /* One row per group, the headings in a column of their own so thirty-odd buttons still read as a list. */
  .groups {
    display: grid;
    gap: 0.35rem;
    flex: 1 1 28rem;
    min-width: 0;
  }

  .group {
    display: grid;
    grid-template-columns: minmax(5.5rem, max-content) minmax(0, 1fr);
    align-items: baseline;
    gap: 0.35rem;
    min-width: 0;
  }

  .buttons,
  .end,
  .nudge {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.3rem;
    min-width: 0;
  }

  .end {
    margin-left: auto;
  }

  .group .label {
    margin-right: 0.15rem;
  }

  /* The engine would refuse it now: a dashed edge and a fainter face, and the reason in words for every reader. */
  .act.off {
    border-style: dashed;
    color: var(--ink-2);
    cursor: not-allowed;
  }

  .act[aria-expanded='true'] {
    border-color: var(--accent);
    border-width: 2px;
    font-weight: 600;
  }

  .watch {
    margin-left: auto;
    font-size: var(--t-13);
  }

  .watch[aria-pressed='true'] {
    color: var(--on-accent);
    background: var(--accent);
    border-color: var(--accent);
    font-weight: 600;
  }

  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
  }

  button {
    min-height: 2rem;
    max-width: 100%;
    border-radius: 4px;
    background: var(--surface);
    overflow-wrap: anywhere;
    text-align: center;
  }

  .act[aria-pressed='true'] {
    color: var(--on-accent);
    background: var(--accent);
    border-color: var(--accent);
    font-weight: 600;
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

  .skip {
    color: var(--accent);
    border-color: var(--accent);
  }

  .ask {
    font-weight: 500;
  }

  .dont {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
    font-size: var(--t-13);
    color: var(--ink-2);
  }

  .lines {
    display: grid;
  }

  .plan,
  .note,
  .status {
    margin: 0;
    font-size: var(--t-13);
  }

  /* What the fight waits for and who has fallen: words first, the weight only underlines them. */
  .status {
    display: grid;
    gap: 0.1rem;
    font-weight: 600;
  }

  .stalled {
    min-width: 0;
    overflow-wrap: anywhere;
    color: var(--ink-2);
  }

  .plan {
    display: flex;
    flex-wrap: wrap;
    gap: 0.15rem 0.9rem;
  }

  .line {
    overflow-wrap: anywhere;
  }

  /* The warning has its own words; the colour and weight only underline them. */
  .line.warn {
    color: var(--warn);
    font-weight: 600;
  }

  .note {
    color: var(--ink-2);
    font-style: italic;
  }

  .keys summary {
    cursor: pointer;
    width: fit-content;
    font-size: var(--t-13);
    color: var(--ink-2);
  }

  .keys dl {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 16rem), 1fr));
    gap: 0.2rem 1rem;
    margin: 0.35rem 0 0;
    font-size: var(--t-13);
  }

  .keys dl > div {
    display: flex;
    gap: 0.45rem;
    align-items: baseline;
  }

  .keys dt,
  .keys dd {
    margin: 0;
  }

  .keys dd {
    color: var(--ink-2);
  }

  kbd {
    font: 500 0.72rem/1 var(--font-num);
    white-space: nowrap;
    background: var(--surface);
    border: 1px solid var(--line-strong);
    border-bottom-width: 2px;
    border-radius: 4px;
    padding: 0.12rem 0.3rem;
  }
</style>
