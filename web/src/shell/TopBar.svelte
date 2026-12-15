<script module lang="ts">
  import { isSkirmishSave } from '../lib/skirmish';
  import type { Snapshot } from '../lib/types';
  import { strings as table } from './strings';

  /** The scene in progress: its title once it has one, and where the party stands, as the Story panel reads it. */
  export function sceneLine(snapshot: Snapshot | null): { title: string | null; place: string | null } {
    return {
      title: snapshot?.current_scene?.title ?? null,
      place: snapshot?.current_scene?.location_name ?? snapshot?.previous_scene?.location_name ?? null,
    };
  }

  /** What the bar says where no scene stands: a skirmish save is one fight with no story, a story waits for its first scene. */
  export function noSceneLine(snapshot: Snapshot | null): string {
    return isSkirmishSave(snapshot?.campaign.name) ? table.skirmish.topBar : table.topBar.noScene;
  }

  /** After a delete: `ondeleted` where the window gives one (it replaces the deleted story's entry), else the plain switch. */
  export function afterDelete(handlers: { ondeleted?: () => void; onswitch: () => void }): void {
    (handlers.ondeleted ?? handlers.onswitch)();
  }
</script>

<script lang="ts">
  import type { Snippet } from 'svelte';
  import Help from '../components/Help.svelte';
  import Now from '../components/Now.svelte';
  import { deleteCampaign } from '../lib/api';
  import type { ConnectionStatus } from '../lib/store.svelte';
  import { FOLD_STEPS, foldLevel, type FoldPart } from './fold';
  import { prefs, type Theme } from './prefs';
  import { strings } from './strings';

  let {
    snapshot,
    status,
    error,
    settingsOpen = false,
    dockCount = 0,
    onbell = () => undefined,
    onsettings,
    onswitch,
    ondeleted,
    onnew,
  }: {
    snapshot: Snapshot | null;
    status: ConnectionStatus;
    error: string | null;
    /** The settings page is on the stage, so the gear reads as pressed. */
    settingsOpen?: boolean;
    /** How many cards wait in the dock; the bell shows it beside the status. */
    dockCount?: number;
    /** The bell was chosen: bring the dock's first card into view. */
    onbell?: () => void;
    onsettings: () => void;
    onswitch: () => void;
    /** The open story was deleted; without it the menu falls back to `onswitch`. */
    ondeleted?: () => void;
    onnew: () => void;
  } = $props();

  const words = strings.topBar;
  const THEMES: Theme[] = ['system', 'light', 'dark'];

  let theme = $state<Theme>(prefs.read('theme'));
  let menuOpen = $state(false);
  let dateOpen = $state(false);
  let confirming = $state(false);
  let typed = $state('');
  let deleteError = $state<string | null>(null);
  /** How many fold steps are taken; parts at this step or below show folded. */
  let level = $state(0);

  let bar: HTMLElement | undefined = $state();
  let measure: HTMLElement | undefined = $state();
  let crest: HTMLElement | undefined = $state();
  let menu: HTMLElement | undefined = $state();
  let datePill: HTMLElement | undefined = $state();
  let datePop: HTMLElement | undefined = $state();

  const scene = $derived(sceneLine(snapshot));
  const now = $derived(snapshot?.calendar_set === false ? null : (snapshot?.now ?? null));
  const campaignName = $derived(snapshot?.campaign.name ?? strings.shell.appName);
  const statusWord = $derived(words.status[status]);

  function setTheme(next: Theme): void {
    theme = next;
    prefs.write('theme', next);
    if (next === 'system') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', next);
  }

  function askDelete(): void {
    confirming = !confirming;
    typed = '';
    deleteError = null;
  }

  async function confirmDelete(campaignId: number): Promise<void> {
    deleteError = null;
    try {
      await deleteCampaign(campaignId);
      confirming = false;
      menuOpen = false;
      afterDelete({ ondeleted, onswitch });
    } catch (problem) {
      deleteError = problem instanceof Error ? problem.message : String(problem);
    }
  }

  /** Reads every foldable part's width in both states off the hidden copy, then folds the real bar to fit. */
  function refold(): void {
    if (!bar || !measure) return;
    const parts: FoldPart[] = [];
    let both = 0;
    for (const wrap of measure.querySelectorAll<HTMLElement>('[data-step]')) {
      const full = wrap.querySelector('[data-v="full"]')?.getBoundingClientRect().width ?? 0;
      const folded = wrap.querySelector('[data-v="folded"]')?.getBoundingClientRect().width ?? 0;
      both += full + folded;
      parts.push({ step: Number(wrap.dataset.step), full, folded });
    }
    const fixed = measure.getBoundingClientRect().width - both;
    const style = getComputedStyle(bar);
    const room = bar.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - 1;
    level = foldLevel(fixed, parts, room);
  }

  $effect(() => {
    if (!bar || !measure) return;
    const observer = new ResizeObserver(refold);
    observer.observe(bar);
    observer.observe(measure);
    refold();
    return () => observer.disconnect();
  });

  function onwindowclick(event: MouseEvent): void {
    const target = event.target as Node | null;
    if (menuOpen && !menu?.contains(target) && !crest?.contains(target)) menuOpen = false;
    if (dateOpen && !datePop?.contains(target) && !datePill?.contains(target)) dateOpen = false;
  }

  function onwindowkey(event: KeyboardEvent): void {
    if (event.key !== 'Escape') return;
    if (menuOpen) {
      menuOpen = false;
      crest?.focus();
    }
    if (dateOpen) {
      dateOpen = false;
      datePill?.focus();
    }
  }
</script>

<svelte:window onclick={onwindowclick} onkeydown={onwindowkey} />

<!-- One foldable part: its full and folded forms side by side while measuring, else the one the level picks. -->
{#snippet fold(step: number, measuring: boolean, full: Snippet, folded: Snippet)}
  <span class="fold" data-step={measuring ? step : undefined}>
    {#if measuring}
      <span class="state" data-v="full">{@render full()}</span><span class="state" data-v="folded">{@render folded()}</span>
    {:else if level >= step}
      {@render folded()}
    {:else}
      {@render full()}
    {/if}
  </span>
{/snippet}

{#snippet nameFull()}<b class="name">{campaignName}</b>{/snippet}
{#snippet nothing()}{/snippet}
{#snippet sceneFull()}<span class="scene-title">{scene.title}</span>{/snippet}
{#snippet weatherFull()}<span class="weather">{now?.weather}</span>{/snippet}
{#snippet weatherFolded()}
  <span class="weather-icon" role="img" aria-label={words.weather(now?.weather ?? '')} title={words.weather(now?.weather ?? '')}>
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 18h10a4 4 0 0 0 0-8 6 6 0 0 0-11.5 1.5A3.3 3.3 0 0 0 7 18z" /></svg>
  </span>
{/snippet}
{#snippet statusFull()}<span class="status-word" aria-hidden="true">{statusWord}</span>{/snippet}

{#snippet items(measuring: boolean)}
  <button
    type="button"
    class="crest"
    aria-label={words.crest}
    aria-haspopup="true"
    aria-expanded={measuring ? undefined : menuOpen}
    title={campaignName}
    onclick={() => (menuOpen = !menuOpen)}
    bind:this={() => crest, (el) => (measuring ? undefined : (crest = el))}
  >
    <svg width="26" height="30" viewBox="0 0 30 34" aria-hidden="true">
      <path d="M2 2h26v15c0 8-6 13-13 15C8 30 2 25 2 17z" class="crest-shield" />
      <path d="M8 20l7-11 7 11M11 20h8" class="crest-mark" />
    </svg>
  </button>
  {@render fold(FOLD_STEPS.campaignName, measuring, nameFull, nothing)}
  <span class="where" title={scene.title ?? undefined}>
    {#if scene.place}
      <b class="place" title={scene.place}>{scene.place}</b>
      {#if scene.title}{@render fold(FOLD_STEPS.sceneName, measuring, sceneFull, nothing)}{/if}
    {:else if scene.title}
      <b class="place" title={scene.title}>{scene.title}</b>
    {:else}
      <span class="empty" title={noSceneLine(snapshot)}>{noSceneLine(snapshot)}</span>
    {/if}
  </span>
  {#if now}
    <button
      type="button"
      class="date"
      aria-expanded={measuring ? undefined : dateOpen}
      aria-label={words.date}
      onclick={() => (dateOpen = !dateOpen)}
      bind:this={() => datePill, (el) => (measuring ? undefined : (datePill = el))}
    >
      <span class="num">{now.date_text}</span>
      <span class="time">{now.time_of_day}</span>
      {@render fold(FOLD_STEPS.weather, measuring, weatherFull, weatherFolded)}
    </button>
  {/if}
  {#if error}<span class="chip bad error" title={error}>{error}</span>{/if}
  <span class="status" title={statusWord}>
    <span class="dot {status}" role="img" aria-label={statusWord}></span>
    {@render fold(FOLD_STEPS.statusLabel, measuring, statusFull, nothing)}
  </span>
  <button type="button" class="bell" class:ringing={dockCount > 0} aria-label={words.bell(dockCount)} title={words.bell(dockCount)} onclick={onbell}>
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 16v-5a6 6 0 0 1 12 0v5l2 2H4z" /><path d="M10 20a2 2 0 0 0 4 0" /></svg>
    {#if dockCount > 0}<span class="bell-count num" aria-hidden="true">{dockCount}</span>{/if}
  </button>
  <button type="button" class="gear" aria-label={words.settings} title={words.settings} aria-pressed={settingsOpen} onclick={onsettings}>
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="3" />
      <path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M5.6 18.4l2.1-2.1M16.3 7.7l2.1-2.1" />
    </svg>
  </button>
{/snippet}

<header class="top" aria-label={words.label} bind:this={bar}>
  <div class="row">{@render items(false)}</div>
  <div class="measure-box" aria-hidden="true">
    <div class="row measure" inert bind:this={measure}>{@render items(true)}</div>
  </div>

  {#if menuOpen}
    <div class="menu" bind:this={menu}>
      <p class="menu-name">{campaignName}</p>
      {#if snapshot}
        <p class="chips">
          <span class="chip">{snapshot.campaign.story_shape}</span>
          <span class="chip"><Help k="session_rhythm" text={words.session(snapshot.session.number)} /></span>
        </p>
      {/if}
      <span class="segmented" role="group" aria-label={words.themeLabel}>
        {#each THEMES as option (option)}
          <button type="button" aria-pressed={theme === option} onclick={() => setTheme(option)}>{strings.shell.theme[option]}</button>
        {/each}
      </span>
      <div class="actions">
        <button type="button" onclick={() => ((menuOpen = false), onswitch())}>{words.switchCampaign}</button>
        <button type="button" onclick={() => ((menuOpen = false), onnew())}>{words.newStory}</button>
        {#if snapshot}
          <button type="button" class="danger" aria-expanded={confirming} onclick={askDelete}>{words.deleteStory}</button>
        {/if}
      </div>
      {#if confirming && snapshot}
        {@const campaign = snapshot.campaign}
        <form
          class="confirm"
          onsubmit={(event) => {
            event.preventDefault();
            if (typed.trim() === campaign.name) confirmDelete(campaign.id);
          }}
        >
          <span class="muted">{words.deleteBefore} <strong>{campaign.name}</strong> {words.deleteAfter}</span>
          <input type="text" bind:value={typed} aria-label={words.campaignName} />
          <button type="submit" class="danger" disabled={typed.trim() !== campaign.name}>{words.delete}</button>
          <button type="button" onclick={askDelete}>{words.cancel}</button>
          {#if deleteError}<span class="chip bad">{deleteError}</span>{/if}
        </form>
      {/if}
    </div>
  {/if}

  {#if dateOpen && now}
    <div class="pop" bind:this={datePop}><Now {now} /></div>
  {/if}
</header>

<style>
  .top {
    position: relative;
    z-index: 3;
    display: flex;
    align-items: center;
    min-width: 0;
    height: 3.5rem;
    padding: 0 0.9rem;
    background: var(--surface);
    border-bottom: 1px solid var(--line);
    font-family: var(--font-ui);
  }

  .row {
    display: flex;
    align-items: center;
    gap: 0.8rem;
    flex: 1;
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
  }

  /* Clips the hidden copy to the bar, so its full width never scrolls whatever holds the bar. */
  .measure-box {
    position: absolute;
    inset: 0;
    overflow: clip;
    visibility: hidden;
    pointer-events: none;
  }

  /* The hidden copy every width is read from: never shrinks, never seen, never reached. */
  .measure {
    position: absolute;
    top: 0;
    left: 0;
    flex: none;
    width: max-content;
    overflow: visible;
    visibility: hidden;
    pointer-events: none;
  }

  .measure .where,
  .measure .place {
    flex: none;
    overflow: visible;
  }

  .fold,
  .state {
    display: inline-flex;
    align-items: center;
    flex: none;
  }

  .crest {
    flex: none;
    display: grid;
    place-items: center;
    padding: 0.1rem;
    border: 1px solid transparent;
    border-radius: 8px;
    background: transparent;
  }

  .crest:hover,
  .crest[aria-expanded='true'] {
    border-color: var(--line);
    background: var(--surface-2);
  }

  .crest-shield {
    fill: var(--accent-bg);
    stroke: var(--accent);
    stroke-width: 1.6;
  }

  .crest-mark {
    fill: none;
    stroke: var(--accent);
    stroke-width: 1.6;
    stroke-linejoin: round;
  }

  .name {
    font: 600 1rem/1.1 var(--font-display);
    color: var(--accent);
  }

  .where {
    display: flex;
    align-items: baseline;
    gap: 0.5rem;
    flex: 0 1 auto;
    min-width: 3rem;
    overflow: hidden;
    padding-left: 0.8rem;
    border-left: 1px solid var(--line);
  }

  .place {
    font-weight: 600;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .scene-title {
    font-size: 0.82rem;
    color: var(--ink-2);
  }

  .date {
    display: inline-flex;
    align-items: center;
    flex: none;
    gap: 0.45rem;
    padding: 0.2rem 0.7rem;
    border: 1px solid var(--line);
    border-radius: 999px;
    background: var(--surface-2);
    color: var(--ink);
    font-size: 0.82rem;
  }

  .date .time,
  .weather {
    color: var(--ink-2);
  }

  .weather {
    font-style: italic;
  }

  .weather-icon {
    display: inline-grid;
    place-items: center;
  }

  .weather-icon svg,
  .bell svg,
  .gear svg {
    width: 18px;
    height: 18px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.6;
    stroke-linecap: round;
    stroke-linejoin: round;
  }

  .error {
    max-width: 16rem;
    overflow: hidden;
    text-overflow: ellipsis;
    flex: 0 1 auto;
  }

  .status {
    display: inline-flex;
    align-items: center;
    gap: 0.35rem;
    flex: none;
    margin-left: auto;
    font-size: 0.78rem;
    color: var(--ink-2);
  }

  /* Each state is its own shape as well as its colour: filled live, a ring while connecting, dashed when lost. */
  .dot {
    display: inline-block;
    width: 9px;
    height: 9px;
    border-radius: 50%;
    border: 2px solid var(--ink-3);
  }

  .dot.live {
    background: var(--good);
    border-color: var(--good);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--good) 25%, transparent);
  }

  .dot.offline {
    border-style: dashed;
    border-color: var(--bad);
  }

  .bell,
  .gear {
    flex: none;
    display: grid;
    place-items: center;
    width: 34px;
    height: 34px;
    padding: 0;
    border: 1px solid transparent;
    border-radius: 8px;
    background: transparent;
    color: var(--ink-2);
  }

  .bell:hover,
  .gear:hover,
  .gear[aria-pressed='true'] {
    border-color: var(--line);
    background: var(--surface-2);
    color: var(--ink);
  }

  /* With cards waiting the bell takes the accent and a count beside it; at zero it is plain. */
  .bell {
    position: relative;
  }

  .bell.ringing {
    color: var(--accent);
  }

  .bell-count {
    position: absolute;
    top: 1px;
    right: 0;
    min-width: 17px;
    height: 17px;
    padding: 0 0.25rem;
    border-radius: 9px;
    background: var(--accent);
    color: var(--on-accent);
    font: 600 0.66rem/17px var(--font-num);
    text-align: center;
  }

  .menu,
  .pop {
    position: absolute;
    top: calc(100% + 4px);
    z-index: 5;
    display: grid;
    gap: 0.6rem;
    padding: 0.8rem 0.9rem;
    background: var(--surface);
    border: 1px solid var(--line-strong);
    border-radius: 10px;
    box-shadow: var(--shadow);
  }

  .menu {
    left: 0.6rem;
    width: min(26rem, calc(100vw - 1.2rem));
  }

  .pop {
    left: 50%;
    transform: translateX(-50%);
  }

  .menu-name {
    margin: 0;
    font: 600 1rem/1.2 var(--font-display);
    color: var(--accent);
  }

  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
    margin: 0;
  }

  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
  }

  .danger {
    color: var(--ink-2);
  }

  .danger:hover {
    color: var(--bad);
    border-color: var(--bad);
  }

  .danger:disabled {
    color: var(--ink-3);
    border-color: var(--line);
    cursor: not-allowed;
  }

  .confirm {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
    font-size: 0.8125rem;
  }

  .confirm input {
    font: inherit;
    color: var(--ink);
    background: var(--surface-2);
    border: 1px solid var(--line);
    padding: 0.15rem 0.4rem;
  }

  .confirm input:focus {
    border-color: var(--accent);
  }
</style>
