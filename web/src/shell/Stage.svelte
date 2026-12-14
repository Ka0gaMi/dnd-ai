<script lang="ts">
  import type { Snippet } from 'svelte';
  import Trail from './Trail.svelte';
  import { buildHash, stageRoute, STAGE_TABS, type Crumb, type Route, type StageTab } from './router';
  import { strings } from './strings';

  let {
    campaignId,
    tab,
    crumbs,
    onnavigate,
    wide = false,
    children,
    dock,
  }: {
    campaignId: number;
    /** The tab on the stage, or null while a page or the settings fill it. */
    tab: StageTab | null;
    crumbs: Crumb[];
    onnavigate: (route: Route) => void;
    /** The map and a fight take the stage's full width; every reading view keeps a comfortable measure. */
    wide?: boolean;
    children: Snippet;
    /** The dock slot at the stage's foot: cards waiting for an answer, never drawn over the view. */
    dock: Snippet;
  } = $props();

  const words = strings.desk;

  /** A link the browser can still open elsewhere; a plain click stays in the window's own history. */
  function follow(event: MouseEvent, route: Route): void {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onnavigate(route);
  }

  /** Proposed in the window note (§3.3), not yet confirmed: keys 1 to 3 pick a stage tab. */
  function tabKeys(event: KeyboardEvent): void {
    const target = event.target;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const picked = STAGE_TABS[Number(event.key) - 1];
    if (picked) onnavigate(stageRoute(campaignId, picked));
  }
</script>

<svelte:window onkeydown={tabKeys} />

<main class="stage">
  <div class="tabs" role="tablist" aria-label={words.stageLabel}>
    {#each STAGE_TABS as option, index (option)}
      {@const route = stageRoute(campaignId, option)}
      <a
        class="tab"
        role="tab"
        href={buildHash(route)}
        aria-selected={tab === option}
        onclick={(event) => follow(event, route)}
      >
        {words.tabs[option]} <span class="kbd">{index + 1}</span>
      </a>
    {/each}
  </div>
  <Trail {crumbs} {onnavigate} />
  <div class="view scroll">
    <div class="content" class:wide>{@render children()}</div>
  </div>
  <section class="dock" aria-label={words.dock.label}>{@render dock()}</section>
</main>

<style>
  .stage {
    display: flex;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    background: var(--bg);
    font-family: var(--font-ui);
  }

  .tabs {
    display: flex;
    align-items: end;
    gap: 0.25rem;
    flex: none;
    padding: 0.5rem 1rem 0;
    border-bottom: 1px solid var(--line);
  }

  .tab {
    position: relative;
    top: 1px;
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    padding: 0.4rem 0.85rem;
    color: var(--ink-2);
    font-weight: 500;
    text-decoration: none;
    border: 1px solid transparent;
    border-bottom: none;
    border-radius: 8px 8px 0 0;
  }

  .tab:hover {
    color: var(--ink);
  }

  /* The chosen tab joins the view beneath it and takes the heavier weight, not only a colour. */
  .tab[aria-selected='true'] {
    color: var(--ink);
    font-weight: 600;
    background: var(--surface);
    border-color: var(--line);
  }

  .kbd {
    font: 500 0.7rem/1 var(--font-num);
    color: var(--ink-2);
    background: var(--surface);
    border: 1px solid var(--line-strong);
    border-bottom-width: 2px;
    border-radius: 4px;
    padding: 0.12rem 0.3rem;
  }

  .view {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
    padding: 0.6rem 1.15rem 2.5rem;
    background: var(--surface);
  }

  /* A reading column of about 1,200 pixels, left-aligned under the tabs, so a wide window never stretches prose. */
  .content {
    display: flex;
    flex-direction: column;
    gap: 1.5rem;
    max-width: 75rem;
  }

  .content.wide {
    max-width: none;
  }

  .dock {
    display: grid;
    gap: 0.4rem;
    flex: none;
    max-height: 60%;
    overflow-y: auto;
    background: var(--surface-2);
  }

  .dock:has(> :global(*)) {
    padding: 0.5rem 0.8rem;
    border-top: 1px solid var(--line);
  }

  /* The roll card's own reminder strip is fixed to the window's foot; room is kept for it so it never covers the card. */
  .dock:has(:global(.waiting)) {
    padding-bottom: 3.25rem;
  }
</style>
