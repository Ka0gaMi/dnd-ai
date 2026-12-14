<script module lang="ts">
  export type ShellPart = 'desk' | 'stage' | 'dock' | 'drawer' | 'fold' | 'cardFrame';
</script>

<script lang="ts">
  import CharacterSheet from '../../components/CharacterSheet.svelte';
  import Companions from '../../components/Companions.svelte';
  import DecisionDialog from '../../components/DecisionDialog.svelte';
  import Fold from '../../components/Fold.svelte';
  import Objectives from '../../components/Objectives.svelte';
  import RollPrompt from '../../components/RollPrompt.svelte';
  import Story from '../../components/Story.svelte';
  import CardFrame from '../../shell/CardFrame.svelte';
  import Desk from '../../shell/Desk.svelte';
  import Dock from '../../shell/Dock.svelte';
  import Drawer from '../../shell/Drawer.svelte';
  import PartyRail from '../../shell/PartyRail.svelte';
  import type { DrawerTab } from '../../shell/prefs';
  import { trail } from '../../shell/router';
  import Stage from '../../shell/Stage.svelte';
  import TopBar from '../../shell/TopBar.svelte';
  import type { FixtureWorld } from '../fixtures/types';
  import { decisionStore, dockCards, noop, rollStore } from '../stores';

  /** The shell's containers, each filled with real components on one fixture world, as the desk fills them. */
  let { part, world, open = true }: { part: ShellPart; world: FixtureWorld; open?: boolean } = $props();

  const now = new Date().toISOString();
  // Built once per entry: the stores are the entry's own state, as the desk's are.
  // svelte-ignore state_referenced_locally
  const rolls = rollStore(world, now);
  // svelte-ignore state_referenced_locally
  const decisions = decisionStore(world, now);
  const cards = $derived(dockCards(rolls, decisions));
  const snapshot = $derived(world.snapshot);
  const crumbs = $derived(trail({ name: 'stage', campaign: world.campaignId, tab: 'scene' }, snapshot.campaign.name));

  // svelte-ignore state_referenced_locally
  let drawerOpen = $state(open);
  let drawerTab = $state<DrawerTab>('sheet');
</script>

{#snippet dockView()}
  <Dock {cards} keyless>
    {#snippet card(first)}
      {#if first.kind === 'roll'}
        <RollPrompt
          prompt={rolls}
          cheat={world.settings.cheat_mode}
          inspiration={snapshot.pc?.inspiration === 1}
          timeoutS={world.settings.roll_timeout_s}
          dcDisclosure={world.settings.dc_disclosure}
          onresolved={noop}
        />
      {:else}
        <DecisionDialog {decisions} timeoutS={world.settings.roll_timeout_s} onresolved={noop} />
      {/if}
    {/snippet}
  </Dock>
{/snippet}

{#snippet scene()}
  <Objectives quests={snapshot.open_quests} chapterId={snapshot.story?.chapter?.id ?? null} />
  <Story {snapshot} />
{/snippet}

{#snippet stageView()}
  <Stage campaignId={world.campaignId} tab="scene" {crumbs} onnavigate={noop}>
    {@render scene()}
    {#snippet dock()}{@render dockView()}{/snippet}
  </Stage>
{/snippet}

{#snippet drawerView()}
  <Drawer
    open={drawerOpen}
    tab={drawerTab}
    onselect={(tab) => (drawerTab = tab)}
    onopen={(tab) => {
      drawerTab = tab;
      drawerOpen = true;
    }}
    onfold={() => (drawerOpen = false)}
  >
    <div class="pane">
      <CharacterSheet pc={snapshot.pc} />
      <Companions companions={snapshot.companions ?? []} />
    </div>
  </Drawer>
{/snippet}

{#if part === 'desk'}
  <Desk {drawerOpen}>
    {#snippet top()}
      <TopBar {snapshot} status="live" error={null} dockCount={cards.length} onsettings={noop} onswitch={noop} onnew={noop} />
    {/snippet}
    {#snippet rail()}
      <PartyRail pc={snapshot.pc} companions={snapshot.companions ?? []} onselect={noop} />
    {/snippet}
    {#snippet stage()}{@render stageView()}{/snippet}
    {#snippet drawer()}{@render drawerView()}{/snippet}
  </Desk>
{:else if part === 'stage'}
  <div class="tall">{@render stageView()}</div>
{:else if part === 'dock'}
  {@render dockView()}
{:else if part === 'drawer'}
  <div class="tall row">{@render drawerView()}</div>
{:else if part === 'fold'}
  <Fold label={snapshot.story?.chapter?.title ?? snapshot.campaign.name} count={snapshot.open_quests.length} campaignId={null} block={null} store={null}>
    <ul>
      {#each snapshot.open_quests as quest (quest.id)}<li>{quest.title}</li>{/each}
    </ul>
  </Fold>
{:else}
  {@const sample = world.card}
  <CardFrame
    kind={sample.kind}
    asker={sample.asker}
    seconds={sample.seconds}
    what={sample.what}
    irreversible={sample.irreversible}
    enter={sample.actions.length > 0}
  >
    {#snippet odds()}{sample.odds}{/snippet}
    {#snippet stakes()}{sample.stakes}{/snippet}
    {#snippet notices()}{sample.notices}{/snippet}
    {#snippet actions()}
      {#each sample.actions as action, index (index)}
        <button type="button" class:primary={index === 0}>{action}</button>
      {/each}
    {/snippet}
    {#snippet why()}{sample.why}{/snippet}
  </CardFrame>
{/if}

<style>
  .tall {
    display: flex;
    flex-direction: column;
    height: 44rem;
    min-height: 0;
  }

  .row {
    flex-direction: row;
    justify-content: flex-end;
  }

  .pane {
    display: flex;
    flex-direction: column;
    gap: 1.5rem;
  }
</style>
