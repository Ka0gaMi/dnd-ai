<script lang="ts">
  import { onDestroy } from 'svelte';
  import CompanionSheet from '../components/CompanionSheet.svelte';
  import LevelUp from '../components/LevelUp.svelte';
  import Lightbox from '../components/Lightbox.svelte';
  import { prefs, type Theme } from '../shell/prefs';
  import { strings } from '../shell/strings';
  import { westmarch } from './fixtures/westmarch';
  import { overlays } from './overlays.svelte';
  import { buildEntries, EXEMPTIONS, GROUPS, type Entry, type GroupId } from './registry';
  import { installStandIn } from './standin';
  import { noop } from './stores';

  /** Leaving goes back where the player came from; the app reloads so no fixture answer stays cached. */
  let { onleave }: { onleave: () => void } = $props();

  const words = strings.gallery;
  const THEMES: Theme[] = ['system', 'light', 'dark'];

  // Installed while the script runs, before any entry mounts, so even an entry's first request is answered here.
  const restore = installStandIn(globalThis);
  onDestroy(restore);

  let generation = $state(0);
  let theme = $state<Theme>(prefs.read('theme'));

  /** Rebuilt by Reset: every store-backed entry starts again with its own fresh store. */
  const entries = $derived.by(() => {
    void generation;
    return buildEntries();
  });

  const inGroup = (group: GroupId): Entry[] => entries.filter((entry) => entry.group === group);
  const exemptIn = (group: GroupId) => EXEMPTIONS.filter((exemption) => exemption.group === group);
  const nameOf = (file: string): string => file.slice(file.lastIndexOf('/') + 1).replace(/\.svelte$/, '');
  const anchor = (group: GroupId): string => `gallery-${group}`;

  function jump(group: GroupId): void {
    const heading = document.getElementById(anchor(group));
    heading?.scrollIntoView({ block: 'start' });
    heading?.focus({ preventScroll: true });
  }

  function setTheme(next: Theme): void {
    theme = next;
    prefs.write('theme', next);
    if (next === 'system') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', next);
  }
</script>

<div class="gallery">
  <header class="head">
    <div class="title">
      <h1>{words.title}</h1>
      <p>{words.intro}</p>
    </div>
    <div class="tools">
      <span class="segmented" role="group" aria-label={strings.topBar.themeLabel}>
        {#each THEMES as option (option)}
          <button type="button" aria-pressed={theme === option} onclick={() => setTheme(option)}>{strings.shell.theme[option]}</button>
        {/each}
      </span>
      <button type="button" onclick={() => (generation += 1)}>{words.reset}</button>
      <button type="button" onclick={onleave}>{words.leave}</button>
    </div>
  </header>

  <nav class="index" aria-label={words.index}>
    <ul>
      {#each GROUPS as group (group)}
        <li>
          <button type="button" onclick={() => jump(group)}>
            {words.groups[group].title} <span class="num">{inGroup(group).length + exemptIn(group).length}</span>
          </button>
        </li>
      {/each}
    </ul>
  </nav>

  {#key generation}
    {#each GROUPS as group (group)}
      {@const list = inGroup(group)}
      <section class="group" aria-labelledby={anchor(group)}>
        <h2 id={anchor(group)} tabindex="-1">{words.groups[group].title}</h2>
        <p class="line">{words.groups[group].line} · {words.count(list.length)}</p>
        {#each list as entry (entry.file)}
          <article class="entry" class:wide={entry.wide}>
            <h3>{nameOf(entry.file)} <code>{words.file(entry.file)}</code></h3>
            <div class="demos">
              {#each [entry.normal, ...entry.stress] as shown, index (index)}
                <figure class="demo" class:narrow={shown.variant === 'narrow'} class:stress={index > 0}>
                  <figcaption>{words.variants[shown.variant]}</figcaption>
                  <div class="frame">
                    <shown.component {...shown.props} />
                  </div>
                </figure>
              {/each}
            </div>
          </article>
        {/each}
        {#each exemptIn(group) as exemption (exemption.file)}
          <article class="entry">
            <h3>{nameOf(exemption.file)} <code>{words.file(exemption.file)}</code></h3>
            <p class="line">{words.exempt}: {exemption.reason}</p>
          </article>
        {/each}
      </section>
    {/each}
  {/key}
</div>

<!-- One of each dialog, as the app mounts them; the entries above open them on their own fixtures. -->
<LevelUp characterId={overlays.levelUpFor} version={overlays.levelUpVersion} onapplied={noop} />
<CompanionSheet snapshot={westmarch.snapshot} />
<Lightbox />

<style>
  .gallery {
    min-height: 100dvh;
    padding: 1rem clamp(0.75rem, 2vw, 2rem) 4rem;
    background: var(--bg);
    color: var(--ink);
    font-family: var(--font-ui);
  }

  .head {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    justify-content: space-between;
    gap: 0.75rem 1.5rem;
    padding-bottom: 0.75rem;
    border-bottom: 1px solid var(--line);
  }

  h1 {
    margin: 0;
    font: 600 1.6rem/1.2 var(--font-display, var(--font-ui));
  }

  .title p,
  .line {
    margin: 0.25rem 0 0;
    color: var(--ink-2);
    font-size: 0.9rem;
  }

  .tools {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.5rem;
  }

  .index {
    position: sticky;
    top: 0;
    z-index: 2;
    margin: 0 calc(-1 * clamp(0.75rem, 2vw, 2rem));
    padding: 0.5rem clamp(0.75rem, 2vw, 2rem);
    background: var(--bg);
    border-bottom: 1px solid var(--line);
  }

  .index ul {
    display: flex;
    flex-wrap: wrap;
    gap: 0.35rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .index .num {
    color: var(--ink-2);
    font-size: 0.8em;
  }

  .group {
    margin-top: 2rem;
  }

  h2 {
    margin: 0;
    font-size: 1.3rem;
    scroll-margin-top: 3.5rem;
  }

  .entry {
    margin-top: 1.25rem;
    padding-top: 0.75rem;
    border-top: 1px solid var(--line);
  }

  h3 {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.25rem 0.6rem;
    margin: 0 0 0.5rem;
    font-size: 1.05rem;
  }

  code {
    color: var(--ink-2);
    font: 400 0.78rem/1.2 var(--font-num, monospace);
    overflow-wrap: anywhere;
  }

  .demos {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 26rem), 1fr));
    gap: 1rem;
    align-items: start;
  }

  /* A wide component takes the full width for each of its entries, one under the other. */
  .entry.wide .demos {
    grid-template-columns: minmax(0, 1fr);
  }

  .demo {
    min-width: 0;
    margin: 0;
  }

  figcaption {
    margin-bottom: 0.3rem;
    color: var(--ink-2);
    font-size: 0.75rem;
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
  }

  .demo.stress figcaption {
    color: var(--enemy);
  }

  /* Each entry draws inside its own frame; what overflows scrolls there, never the page sideways. */
  .frame {
    min-width: 0;
    max-height: 100dvh;
    overflow: auto;
    padding: 0.75rem;
    background: var(--bg);
    border: 1px dashed var(--line-strong);
    border-radius: 8px;
  }

  .demo.narrow .frame {
    max-width: 22rem;
  }
</style>
