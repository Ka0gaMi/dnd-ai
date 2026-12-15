<script lang="ts">
  import { Previewer } from '../lib/act';
  import {
    addFoe,
    changeCount,
    crText,
    foeTotal,
    removeFoe,
    searchBestiary,
    type BestiaryCreature,
    type FoeChange,
    type FoeLimits,
    type FoePick,
    type MapSize,
  } from '../lib/skirmish';
  import { strings } from '../shell/strings';

  let {
    limits,
    sizes,
    foes,
    size,
    onfoes,
    onsize,
    query: startQuery = '',
    search = searchBestiary,
  }: {
    limits: FoeLimits;
    sizes: MapSize[];
    foes: FoePick[];
    /** Null: the scenario's own map size. */
    size: MapSize | null;
    onfoes: (foes: FoePick[]) => void;
    onsize: (size: MapSize | null) => void;
    /** A search already typed, for the gallery. */
    query?: string;
    search?: (query: string) => Promise<BestiaryCreature[]>;
  } = $props();

  const words = strings.skirmish.foes;
  const SHOWN = 8;
  const id = $props.id();

  // svelte-ignore state_referenced_locally -- the caller's query is a starting point, not a live binding.
  let query = $state(startQuery);
  let results = $state<BestiaryCreature[]>([]);
  let searched = $state(false);
  /** The page's own refusal of the last change, in words, before any call is made. */
  let why = $state<string | null>(null);
  const searcher = new Previewer<BestiaryCreature[]>(250);

  $effect(() => {
    const wanted = query.trim();
    if (wanted.length < 2) {
      searcher.cancel();
      results = [];
      searched = false;
      return;
    }
    searcher.request(
      () => search(wanted),
      (found) => {
        results = found ?? [];
        searched = true;
      },
    );
  });

  $effect(() => () => searcher.cancel());

  function apply(change: FoeChange): void {
    if (change.ok) {
      why = null;
      onfoes(change.foes);
    } else {
      why = change.why;
    }
  }

  function remove(creature: string): void {
    why = null;
    onfoes(removeFoe(foes, creature));
  }

  const count = $derived(foeTotal(foes));
</script>

<section class="foes" aria-labelledby="{id}-heading">
  <h4 id="{id}-heading" class="sub">{words.heading}</h4>
  <p class="hint muted">{words.hint}</p>

  <label class="field">
    <span class="label">{words.search}</span>
    <input type="search" bind:value={query} placeholder={words.searchPlaceholder} autocomplete="off" />
  </label>
  {#if results.length > 0}
    <ul class="results" aria-label={words.results}>
      {#each results.slice(0, SHOWN) as creature (creature.name)}
        <li>
          <button type="button" class="add" aria-label={words.add(creature.name)} onclick={() => apply(addFoe(foes, creature.name, limits))}>
            <span class="plus" aria-hidden="true">+</span>
            <span class="add-name">{creature.name}</span>
            <span class="num muted add-meta">{words.creature(crText(creature.cr), creature.size, creature.type)}</span>
          </button>
        </li>
      {/each}
    </ul>
  {:else if searched}
    <p class="empty">{words.noMatch}</p>
  {/if}

  <div class="list-head">
    <span class="label">{words.list}</span>
    <span class="num muted total">{words.total(count, limits.total)}</span>
  </div>
  {#if foes.length === 0}
    <p class="empty">{words.none}</p>
  {:else}
    <ul class="picked">
      {#each foes as foe (foe.creature)}
        <li>
          <span class="foe-name">{foe.creature}</span>
          <span class="stepper" role="group" aria-label={words.count(foe.creature)}>
            <button type="button" aria-label={words.fewer(foe.creature)} onclick={() => apply(changeCount(foes, foe.creature, foe.count - 1, limits))}>−</button>
            <span class="num count" aria-live="polite">{foe.count}</span>
            <button type="button" aria-label={words.more(foe.creature)} onclick={() => apply(changeCount(foes, foe.creature, foe.count + 1, limits))}>+</button>
          </span>
          <button type="button" class="remove" aria-label={words.remove(foe.creature)} onclick={() => remove(foe.creature)}>{words.removeWord}</button>
        </li>
      {/each}
    </ul>
  {/if}
  {#if why}<p class="why" role="alert">{why}</p>{/if}

  <label class="field size">
    <span class="label">{words.size}</span>
    <select value={size ?? ''} onchange={(event) => onsize((event.currentTarget.value || null) as MapSize | null)}>
      <option value="">{words.sizes.scenario}</option>
      {#each sizes as option (option)}
        <option value={option}>{words.sizes[option]}</option>
      {/each}
    </select>
  </label>
</section>

<style>
  .foes {
    display: grid;
    gap: 0.5rem;
    min-width: 0;
  }

  .sub {
    font-size: var(--t-15);
    color: var(--ink);
  }

  .hint {
    margin: 0;
    font-size: var(--t-13);
  }

  .field {
    display: grid;
    gap: 0.2rem;
    min-width: 0;
  }

  .field,
  .results {
    max-width: 30rem;
  }

  select {
    font: inherit;
    max-width: 100%;
    color: var(--ink);
    background: var(--surface-raised);
    border: 1px solid var(--rule);
    padding: 0.25rem 0.4rem;
  }

  ul {
    list-style: none;
    margin: 0;
    padding: 0;
  }

  .results {
    display: grid;
    border: 1px solid var(--rule);
    background: var(--surface);
  }

  .results li + li {
    border-top: 1px solid var(--rule);
  }

  .add {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.1rem 0.5rem;
    width: 100%;
    text-align: left;
    border: none;
    padding: 0.3rem 0.5rem;
  }

  .add:hover {
    background: var(--accent-soft);
  }

  .plus {
    color: var(--accent);
    font-weight: 600;
  }

  .add-name {
    overflow-wrap: anywhere;
  }

  .add-meta {
    font-size: var(--t-12);
  }

  .list-head {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    justify-content: space-between;
    gap: 0.5rem;
    margin-top: 0.3rem;
  }

  .total {
    font-size: var(--t-12);
  }

  .picked li {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.4rem 0.6rem;
    padding: 0.3rem 0;
    border-bottom: 1px solid var(--rule);
  }

  .foe-name {
    flex: 1 1 10rem;
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .stepper {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
  }

  .stepper button {
    min-width: 1.9rem;
    padding: 0.05rem 0.4rem;
  }

  .count {
    min-width: 1.5rem;
    text-align: center;
  }

  .remove {
    font-size: var(--t-13);
    color: var(--ink-muted);
  }

  .why {
    margin: 0;
    padding: 0.3rem 0.5rem;
    font-size: var(--t-13);
    color: var(--bad);
    border-left: 3px solid var(--bad);
    background: var(--surface-raised);
  }

  .size {
    justify-self: start;
  }

  .empty {
    margin: 0;
    font-size: var(--t-13);
  }
</style>
