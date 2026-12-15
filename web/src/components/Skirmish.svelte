<script lang="ts">
  import Help from './Help.svelte';
  import SkirmishFoes from './SkirmishFoes.svelte';
  import SkirmishParty from './SkirmishParty.svelte';
  import SkirmishShelf from './SkirmishShelf.svelte';
  import {
    DifficultyGauge,
    freshForm,
    getSkirmishes,
    launchBody,
    launchSkirmish,
    loadOwnCharacters,
    ownCharacterOffered,
    orderScenarios,
    type Difficulty,
    type OwnCharacter,
    type ScenarioItem,
    type SetupForm,
    type ShownDifficulty,
    type SkirmishList,
  } from '../lib/skirmish';
  import { strings } from '../shell/strings';

  let {
    onopen,
    initial,
    characters: givenCharacters,
  }: {
    /** Opens a skirmish save's fight by its campaign id. */
    onopen: (campaignId: number) => void;
    /** The listing to start from, for the gallery; undefined loads it. */
    initial?: SkirmishList;
    /** The player's characters, for the gallery; null hides the option, undefined loads them. */
    characters?: OwnCharacter[] | null;
  } = $props();

  const words = strings.skirmish;
  const id = $props.id();

  // svelte-ignore state_referenced_locally -- the caller's listing is a starting point, not a live binding.
  let list = $state<SkirmishList | null>(initial ?? null);
  let failed = $state(false);
  // svelte-ignore state_referenced_locally -- the same: given once, else loaded.
  let characters = $state<OwnCharacter[] | null>(givenCharacters ?? null);
  /** The tutorial is chosen to begin with. */
  // svelte-ignore state_referenced_locally -- the first scenario of a given listing, so the first paint has a form.
  let form = $state<SetupForm | null>(initial && initial.scenarios.length > 0 ? freshForm(orderScenarios(initial.scenarios)[0]!) : null);
  let yoursOpen = $state(false);
  let shown = $state<ShownDifficulty>({ word: null, checking: false });
  let launching = $state(false);
  let refusal = $state<string | null>(null);

  const scenarios = $derived(orderScenarios(list?.scenarios ?? []));
  const offered = $derived(ownCharacterOffered(characters));
  const changed = $derived(form !== null && (form.foes.length > 0 || form.size !== null || form.partyFrom !== null));
  const gauge = new DifficultyGauge((next) => (shown = next));

  async function load(): Promise<void> {
    failed = false;
    try {
      list = await getSkirmishes();
    } catch {
      failed = true;
    }
  }

  $effect(() => {
    if (initial === undefined) void load();
    if (givenCharacters === undefined) void loadOwnCharacters().then((found) => (characters = found));
  });

  /** A listing loaded here starts on its first scenario too. */
  $effect(() => {
    if (form === null && scenarios.length > 0) form = freshForm(scenarios[0]!);
  });

  $effect(() => {
    if (form) gauge.update($state.snapshot(form) as SetupForm);
  });

  $effect(() => () => gauge.stop());

  /** Another scenario keeps the player's own foes, map and character; only the practice yard's choices are its own. */
  function choose(scenario: ScenarioItem): void {
    if (form?.scenario.id === scenario.id) return;
    const kept = form ? { foes: form.foes, size: form.size, partyFrom: form.partyFrom } : {};
    form = { ...freshForm(scenario), ...kept };
    refusal = null;
  }

  async function start(): Promise<void> {
    if (!form || launching) return;
    launching = true;
    refusal = null;
    try {
      const launched = await launchSkirmish(launchBody($state.snapshot(form) as SetupForm));
      onopen(launched.campaign_id);
    } catch (problem) {
      refusal = problem instanceof Error ? problem.message : String(problem);
    } finally {
      launching = false;
    }
  }

  const levels = (choices: NonNullable<ScenarioItem['choices']>): number[] =>
    Array.from({ length: choices.level.max - choices.level.min + 1 }, (_, i) => choices.level.min + i);
</script>

{#snippet difficulty(word: Difficulty)}
  <Help help={{ title: words.difficulty.words[word], text: `${words.difficulty.help[word]} ${words.difficulty.measure}` }} text={words.difficulty.words[word]} />
{/snippet}

<main class="skirmish">
  <h1>{words.title}</h1>
  <p class="intro prose muted">{words.intro}</p>

  {#if list === null}
    {#if failed}
      <p class="why" role="alert">{words.loadFailed}</p>
      <button type="button" onclick={load}>{words.retry}</button>
    {:else}
      <p class="empty">{words.loading}</p>
    {/if}
  {:else}
    <div class="play">
      <section aria-labelledby="{id}-pick">
        <h2 id="{id}-pick" class="section-title">{words.pick.heading}</h2>
        <div class="cards" role="radiogroup" aria-label={words.pick.label}>
          {#each scenarios as scenario, index (scenario.id)}
            {@const chosen = form?.scenario.id === scenario.id}
            <div class="card" class:chosen>
              <label class="pick">
                <span class="top">
                  <input
                    type="radio"
                    name="{id}-scenario"
                    value={scenario.id}
                    checked={chosen}
                    aria-describedby="{id}-{scenario.id}-what"
                    onchange={() => choose(scenario)}
                  />
                  <span class="title">{scenario.title}</span>
                  {#if index === 0 && scenario.id === 'tutorial'}<span class="chip accent">{words.pick.startHere}</span>{/if}
                </span>
                <span class="what prose" id="{id}-{scenario.id}-what">{scenario.description}</span>
                <span class="line"><span class="label">{words.pick.party}</span> <span>{scenario.party}</span></span>
                <span class="line"><span class="label">{words.pick.foes}</span> <span>{scenario.foes}</span></span>
              </label>
              <p class="hard"><span class="label">{words.difficulty.label}</span> {@render difficulty(scenario.difficulty)}</p>
            </div>
          {/each}
        </div>
      </section>

      {#if form}
        {@const choices = form.scenario.choices}
        <section class="setup" aria-labelledby="{id}-setup">
          <h2 id="{id}-setup" class="section-title">{words.setup.heading(form.scenario.title)}</h2>
          <p class="hard">
            <span class="label">{words.difficulty.label}</span>
            {#if shown.word}{@render difficulty(shown.word)}{:else if !shown.checking}<span class="empty">{words.difficulty.unknown}</span>{/if}
            {#if shown.checking}<span class="empty" aria-live="polite">{words.difficulty.checking}</span>{/if}
          </p>
          {#if form.partyFrom}<p class="note muted">{words.difficulty.ownParty}</p>{/if}

          {#if choices && form.practice && !form.partyFrom}
            <div class="practice">
              <label class="field">
                <span class="label">{words.setup.practiceClass}</span>
                <select bind:value={form.practice.class}>
                  {#each choices.classes as option (option)}<option value={option}>{option}</option>{/each}
                </select>
              </label>
              <label class="field">
                <span class="label">{words.setup.practiceLevel}</span>
                <select bind:value={form.practice.level}>
                  {#each levels(choices) as option (option)}<option value={option}>{option}</option>{/each}
                </select>
              </label>
            </div>
          {/if}

          <details class="yours" bind:open={yoursOpen}>
            <summary>
              <span class="yours-title">{words.setup.yours}</span>
              {#if changed}<span class="chip accent">{words.setup.changed}</span>{/if}
            </summary>
            <p class="hint muted">{words.setup.yoursHint}</p>
            <div class="yours-body">
              <SkirmishFoes
                limits={list.limits.foes}
                sizes={list.limits.sizes}
                foes={form.foes}
                size={form.size}
                onfoes={(foes) => form && (form.foes = foes)}
                onsize={(size) => form && (form.size = size)}
              />
              {#if offered && characters}
                <SkirmishParty {characters} partyFrom={form.partyFrom} onchange={(partyFrom) => form && (form.partyFrom = partyFrom)} />
              {/if}
            </div>
          </details>

          <div class="go">
            <button type="button" class="start" disabled={launching} aria-busy={launching} onclick={start}>
              {launching ? words.setup.starting : words.setup.start}
            </button>
            {#if refusal}<p class="why" role="alert">{refusal}</p>{/if}
          </div>
        </section>
      {/if}
    </div>

    <SkirmishShelf skirmishes={list.skirmishes} {onopen} onchanged={load} />
  {/if}
</main>

<style>
  main {
    max-width: 112rem;
    padding: 2.5rem 2rem 4rem clamp(1.5rem, 6vw, 5rem);
    display: grid;
    gap: 1.6rem;
  }

  h1 {
    font-family: var(--font-display);
    font-size: var(--t-36);
    color: var(--accent);
  }

  .intro {
    margin: -1rem 0 0;
  }

  section {
    min-width: 0;
  }

  /* Wide enough, the chosen fight and its Start sit beside the cards and stay in view while they scroll. */
  .play {
    display: grid;
    gap: 1.6rem;
    align-items: start;
  }

  @media (min-width: 72rem) {
    .play {
      grid-template-columns: minmax(0, 1fr) minmax(24rem, 30rem);
    }

    .setup {
      position: sticky;
      top: 1rem;
      max-height: calc(100vh - 2rem);
      overflow-y: auto;
    }
  }

  .cards {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 18rem), 1fr));
    gap: 0.8rem;
  }

  .card {
    display: grid;
    grid-template-rows: 1fr auto;
    gap: 0.4rem;
    min-width: 0;
    padding: 0.7rem 0.8rem;
    background: var(--surface);
    border: 1px solid var(--rule);
    border-left: 3px solid var(--rule);
  }

  /* The chosen card is ruled in the accent and its radio is checked, not only coloured. */
  .card.chosen {
    border-color: var(--accent);
    background: var(--accent-soft);
  }

  .card:hover {
    border-color: var(--accent);
  }

  .pick {
    display: grid;
    align-content: start;
    gap: 0.3rem;
    cursor: pointer;
    min-width: 0;
  }

  /* The radio stays beside its title however long the title runs. */
  .top {
    display: flex;
    align-items: center;
    gap: 0.5rem;
  }

  .top .chip {
    flex: none;
  }

  .top input {
    flex: none;
    margin: 0;
    accent-color: var(--accent);
  }

  .title {
    font-family: var(--font-display);
    font-size: var(--t-18);
    color: var(--accent);
    overflow-wrap: anywhere;
    min-width: 0;
  }

  .what {
    font-size: var(--t-15);
  }

  .line {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.1rem 0.5rem;
    font-size: var(--t-13);
    overflow-wrap: anywhere;
  }

  .line > span:last-child {
    min-width: 0;
    flex: 1 1 10rem;
  }

  .hard {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.5rem;
    margin: 0;
  }

  .setup {
    display: grid;
    gap: 0.7rem;
    padding: 0.9rem 1rem 1rem;
    background: var(--surface);
    border: 1px solid var(--rule);
    border-left: 3px solid var(--accent);
  }

  .setup .section-title {
    margin-bottom: 0;
    overflow-wrap: anywhere;
  }

  .note,
  .hint {
    margin: 0;
    font-size: var(--t-13);
  }

  .practice {
    display: flex;
    flex-wrap: wrap;
    gap: 0.6rem 1.2rem;
  }

  .field {
    display: grid;
    gap: 0.2rem;
  }

  select {
    font: inherit;
    color: var(--ink);
    background: var(--surface-raised);
    border: 1px solid var(--rule);
    padding: 0.25rem 0.4rem;
  }

  .yours {
    border-top: 1px solid var(--rule);
    padding-top: 0.6rem;
  }

  .yours > summary {
    flex-wrap: wrap;
  }

  .yours-title {
    font-weight: 600;
  }

  .yours > .hint {
    margin: 0.35rem 0 0.6rem;
  }

  .yours-body {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 22rem), 1fr));
    gap: 1.2rem 2rem;
    align-items: start;
  }

  .go {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.6rem 1rem;
  }

  .start {
    padding: 0.4rem 1.2rem;
    font-weight: 600;
    color: var(--on-accent);
    background: var(--accent);
    border-color: var(--accent);
  }

  .start:hover {
    color: var(--on-accent);
    filter: brightness(1.08);
  }

  .start:disabled {
    cursor: wait;
    opacity: 0.85;
  }

  .why {
    flex: 1 1 18rem;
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
