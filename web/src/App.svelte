<script lang="ts">
  import { untrack } from 'svelte';
  import Battle from './components/Battle.svelte';
  import CampaignPicker from './components/CampaignPicker.svelte';
  import CharacterSheet from './components/CharacterSheet.svelte';
  import ClosingCard from './components/ClosingCard.svelte';
  import Codex from './components/Codex.svelte';
  import CompanionSheet from './components/CompanionSheet.svelte';
  import Companions from './components/Companions.svelte';
  import DeathCard from './components/DeathCard.svelte';
  import DecisionDialog from './components/DecisionDialog.svelte';
  import DiceLog from './components/DiceLog.svelte';
  import EncounterSummary from './components/EncounterSummary.svelte';
  import Glossary from './components/Glossary.svelte';
  import Journal from './components/Journal.svelte';
  import LevelUp from './components/LevelUp.svelte';
  import Library from './components/Library.svelte';
  import Lightbox from './components/Lightbox.svelte';
  import NewStory from './components/NewStory.svelte';
  import Objectives from './components/Objectives.svelte';
  import PlayProfile from './components/PlayProfile.svelte';
  import ReactionCard from './components/ReactionCard.svelte';
  import RegionMapPanel from './components/RegionMapPanel.svelte';
  import RollPrompt from './components/RollPrompt.svelte';
  import Settings from './components/Settings.svelte';
  import Skirmish from './components/Skirmish.svelte';
  import Story from './components/Story.svelte';
  import TipCard from './components/TipCard.svelte';
  import WorldPanel from './components/WorldPanel.svelte';
  import { addJournalEntry, getCampaigns, getGlossary, getPortraitStatus, getRolls, rewindCampaign } from './lib/api';
  import {
    closingChoices,
    closingWords,
    endedWindowFight,
    skirmishOf,
    type ClosingChoice,
    type EndedEncounter,
  } from './lib/closing';
  import { connectLive } from './lib/connection';
  import { decisionTitle } from './lib/decisions.svelte';
  import { deathCard, deathChoices, keepFoughtOn, pcOf, type DeathChoice } from './lib/fallen';
  import { openCompanionSheet } from './lib/companionSheet.svelte';
  import { autoPickId, watchCampaigns } from './lib/picker';
  import {
    creatureName,
    creaturePortrait,
    portraitFor,
    portraitVersion,
    wantCreaturePortrait,
  } from './lib/portraits.svelte';
  import {
    campaignGone,
    getSkirmishes,
    isSkirmishSave,
    loadSkirmishIds,
    rematchSkirmish,
    sceneSwapKey,
    skirmishTrail,
    type SkirmishItem,
  } from './lib/skirmish';
  import { GameStore } from './lib/store.svelte';
  import { arriveTips, dueTips, tipCard, tipFacts, type TipId } from './lib/tips';
  import { TurnController } from './lib/turn.svelte';
  import type { CampaignListItem, Combatant, GlossaryEntry } from './lib/types';
  import Chronicle from './shell/Chronicle.svelte';
  import Desk from './shell/Desk.svelte';
  import Dock from './shell/Dock.svelte';
  import { cardWorking, type DockCard } from './shell/dock';
  import Drawer from './shell/Drawer.svelte';
  import { chooseDrawerOpen, chooseDrawerTab, drawerOpen } from './shell/drawer';
  import PageView from './shell/PageView.svelte';
  import PartyRail, { openMember } from './shell/PartyRail.svelte';
  import { prefs, type DrawerTab } from './shell/prefs';
  import {
    buildHash,
    createRouter,
    routeCampaign,
    SHELF,
    stageRoute,
    startRoute,
    trail,
    type Route,
  } from './shell/router';
  import Stage from './shell/Stage.svelte';
  import { strings } from './shell/strings';
  import TopBar from './shell/TopBar.svelte';
  import Trail from './shell/Trail.svelte';

  const FIGHT_VIEWS = ['battle', 'story'] as const;
  type FightView = (typeof FIGHT_VIEWS)[number];

  const store = new GameStore();
  /** The fight's turn controls, kept here so the tips can read the same previews the turn bar shows. */
  const turn = new TurnController(store.combat);
  const remembered = prefs.read('campaign');
  const start = startRoute(location.hash, location.search, remembered);

  let route = $state<Route>(start);
  /** The open campaign: the route's own, kept while the settings page or the wizard is up. */
  let campaignId = $state<number | null>(
    routeCampaign(start) ?? (start.name === 'shelf' || start.name === 'skirmish' ? null : remembered),
  );
  let campaigns = $state<CampaignListItem[]>([]);
  let glossary = $state<GlossaryEntry[]>([]);
  let fight = $state<FightView>('battle');
  let portraitsEnabled = $state(true);

  let innerWidth = $state(typeof window === 'undefined' ? 0 : window.innerWidth);
  let drawerChoice = $state(prefs.read('drawer'));
  let drawerTab = $state<DrawerTab>(prefs.read('drawerTab'));
  /** Opened for the moment by a key, a request or the rail, without changing the remembered choice. */
  let drawerPeek = $state(false);

  const router = createRouter(window, start, (next) => {
    // Leaving the gallery reloads the window, so no fixture answer stays in a module's cache.
    if (route.name === 'gallery' && next.name !== 'gallery') {
      location.reload();
      return;
    }
    route = next;
    applyRoute(next);
  });
  applyRoute(start);

  const battle = $derived(store.combat.state);
  const inCombat = $derived(battle?.encounter.status === 'active');
  /** A fight the window ran has ended: the closing card heads the Scene and the fight stays below it. */
  const ended = $derived(endedWindowFight(battle));
  /** A fight the window runs keeps "m" for its own move, so the Battle and Story swap is the tabs alone there. */
  const swapKey = $derived(sceneSwapKey(battle));
  /** The open chapter tags the rows the "this chapter" filters work on. */
  const chapterId = $derived(store.snapshot?.story?.chapter?.id ?? null);
  const onShelf = $derived(route.name === 'shelf');
  /** The gallery is a building tool on fixtures: while it is open the window opens no connection and asks the server nothing. */
  const inGallery = $derived(route.name === 'gallery');
  const isDrawerOpen = $derived(drawerPeek || drawerOpen(drawerChoice, innerWidth));
  /** The Map tab and a fight showing its battle take the stage's full width. */
  const wide = $derived(
    route.name === 'stage' && (route.tab === 'map' || (route.tab === 'scene' && ((inCombat && fight === 'battle') || ended))),
  );
  const crumbs = $derived(
    skirmishTrail(trail(route, store.snapshot?.campaign.name ?? null, campaignId), store.snapshot?.campaign.name),
  );
  /** The skirmish this save is, once the listing is in: its scenario, its id for another go, and its record once ended. */
  let skirmishes = $state<SkirmishItem[] | null>(null);
  const isSkirmish = $derived(isSkirmishSave(store.snapshot?.campaign.name));
  const skirmish = $derived(skirmishOf(skirmishes, campaignId));
  const hasCheckpoint = $derived(store.snapshot?.has_checkpoint !== false);

  /** The closing card's words, from the fight's end and the skirmish record. */
  const closingSaid = $derived(
    closingWords({
      outcome: battle && ended ? battle.encounter.outcome : (skirmish?.record?.outcome ?? null),
      detail: battle && ended ? ((battle.encounter as EndedEncounter).outcome_detail ?? null) : null,
      record: skirmish?.state === 'ended' ? skirmish.record : null,
      recordComing: isSkirmish,
    }),
  );
  /** A skirmish save opened after its fight ended: no fight state is left, so the card stands on its record alone. */
  const closedOnLoad = $derived(!battle && skirmish?.state === 'ended' && skirmish.record !== null);

  const pc = $derived(pcOf(battle));
  /** The fight in which the player chose to fight on with the others: the death card stays away while it runs. */
  let foughtOn = $state<number | null>(null);
  /** The player character died in a fight the window runs: the death card comes to the dock, quiet while the fight goes on. */
  const death = $derived(deathCard(battle, foughtOn));
  /** Said once, politely, when the death card is put away. */
  const foughtOnSaid = $derived(foughtOn !== null && inCombat && pc ? strings.fightCards.death.foughtOn(pc.name) : '');

  /** Another fight, or a rewind that brings the character back, lets the choice to fight on go. */
  $effect(() => {
    const kept = keepFoughtOn(battle, untrack(() => foughtOn));
    untrack(() => {
      if (kept !== foughtOn) foughtOn = kept;
    });
  });

  /** The tutorial's tips: which this player has seen, whether they are off, and which are in the dock now. */
  let tipsSeen = $state<string[]>(prefs.read('tipsSeen'));
  let tipsOff = $state(prefs.read('tipsOff'));
  let tipsOpen = $state<TipId[]>([]);
  const facts = $derived(
    tipFacts({
      tutorial: skirmish?.scenario === 'tutorial',
      battle: inCombat ? battle : null,
      actor: turn.actor,
      beatsWaiting: store.combat.beatsWaiting,
      rollOpen: store.prompts.queue.length > 0,
      reactionOpen: store.reactions.queue.length > 0,
      provokeShown: turn.planLines.some((line) => line.warn),
    }),
  );

  /** Every card waiting for an answer, from the stores that hold them; the dock puts them in order. */
  const dockCards = $derived<DockCard[]>([
    ...store.prompts.queue.map((row) => ({
      kind: 'roll',
      key: `roll:${row.id}`,
      seq: row.id,
      at: Date.parse(row.created_at),
      label: strings.roll.heading,
      what: row.purpose,
      enter: true,
      // The dice editor is open on it.
      working: store.prompts.current?.id === row.id && cardWorking(store.prompts.phase),
    })),
    ...store.reactions.queue.map((row) => ({
      kind: 'reaction',
      key: `reaction:${row.id}`,
      seq: row.id,
      at: Date.parse(row.created_at),
      label: strings.fightCards.reaction.kind,
      what: row.trigger,
      // A reaction is a decision: clicked, or reached by Tab.
      enter: false,
    })),
    ...(death ? [death] : []),
    ...tipsOpen.map(tipCard),
    ...store.decisions.queue.map((row) => ({
      kind: 'decision',
      key: `decision:${row.id}`,
      seq: row.id,
      label: strings.decision.kind,
      what: decisionTitle(row),
      enter: false,
      // The Edit form is open on it, its answer in flight included; an answered decision is finished and holds nothing.
      working: store.decisions.current?.id === row.id && cardWorking(store.decisions.phase),
    })),
  ]);
  let dockView: Dock | undefined = $state();

  /** The cards the fight waits on, for the stalled rule: rolls, reactions and decisions. */
  $effect(() => {
    turn.cardsOpen = store.prompts.queue.length + store.reactions.queue.length + store.decisions.queue.length;
  });

  /** While a reaction card is open the other side's later steps wait, so the map shows the moment it is about. */
  $effect(() => {
    const card = store.reactions.current;
    untrack(() => store.combat.holdBeatsForReaction(card !== null, card?.reactor_name ?? null));
  });

  /** A tip whose moment has come joins the dock once; it is marked seen as it arrives. */
  $effect(() => {
    const due = dueTips(facts, untrack(() => tipsSeen), tipsOff);
    if (due.length === 0) return;
    untrack(() => {
      const next = arriveTips(tipsOpen, tipsSeen, due);
      if (next.seen.length === tipsSeen.length) return;
      tipsOpen = next.open;
      tipsSeen = next.seen;
      prefs.write('tipsSeen', next.seen);
    });
  });

  function dismissTip(id: TipId): void {
    tipsOpen = tipsOpen.filter((open) => open !== id);
  }

  /** "No more tips": every tip goes, and none comes again. */
  function tipsAllOff(): void {
    tipsOff = true;
    prefs.write('tipsOff', true);
    tipsOpen = [];
  }

  /** Another go, a rewind, the way back or fighting on, from the closing card or the death card; a refusal is thrown for the card to show. */
  async function afterFight(choice: ClosingChoice | DeathChoice): Promise<void> {
    const id = campaignId;
    if (choice === 'fight-on') {
      foughtOn = battle?.encounter.id ?? null;
      return;
    }
    if (choice === 'back') {
      router.go({ name: 'skirmish' });
      return;
    }
    if (choice === 'rewind') {
      if (id === null) return;
      await rewindCampaign(id);
      store.resubscribe?.();
      return;
    }
    if (!skirmish) return;
    const launched = await rematchSkirmish(skirmish.id, choice === 'new' ? 'new' : 'same');
    router.go(stageRoute(launched.campaign_id));
  }

  /** The player's last words for a fallen character, kept as their own journal line. */
  async function keepLastWords(text: string): Promise<void> {
    if (campaignId !== null) await addJournalEntry(campaignId, text);
  }

  /** The server's own portrait wins; a party member's sheet or a monster's creature name fills the rest. */
  function portraitOf(combatant: Combatant): string | null {
    return portraitFor(combatant, (c) => {
      if (c.character_id === null) return creaturePortrait(creatureName(c.name));
      const pc = store.snapshot?.pc;
      if (pc?.id === c.character_id) return pc.portrait_path ?? null;
      return store.snapshot?.companions?.find((m) => m.id === c.character_id)?.portrait_path ?? null;
    });
  }

  function refreshRolls(): void {
    if (campaignId === null) return;
    getRolls(campaignId)
      .then((rows) => store.setRolls(rows))
      .catch(() => undefined);
  }
  /** The sheet shows what the PC's combatant is concentrating on while a fight is running. */
  const concentration = $derived(
    battle?.combatants.find((c) => c.kind === 'pc')?.concentration?.name ?? null,
  );

  /** "m" swaps the Scene between the fight and the story, and "c" opens the codex; "/" is the glossary's own. */
  function onkeydown(event: KeyboardEvent): void {
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
    if (event.key === 'm' && swapKey) fight = fight === 'battle' ? 'story' : 'battle';
    if (event.key === 'c' && campaignId !== null) reveal('codex');
  }

  /** The route moved: open, keep or close the campaign it names. */
  function applyRoute(next: Route): void {
    const id = routeCampaign(next);
    if (id !== null) {
      if (id !== campaignId) {
        clearCampaign();
        campaignId = id;
      }
    } else if (next.name === 'shelf' || next.name === 'skirmish') {
      if (campaignId !== null) clearCampaign();
      campaignId = null;
    } else if (next.name === 'settings' && campaignId === null) {
      router.replace(SHELF);
    }
  }

  function clearCampaign(): void {
    store.snapshot = null;
    store.rolls = [];
    store.combat.clearEncounter();
    store.prompts.clear();
    store.decisions.clear();
    store.reactions.clear();
    tipsOpen = [];
  }

  /** After a delete or restore, so the list does not wait for the next poll. */
  async function refreshCampaigns(): Promise<void> {
    campaigns = await getCampaigns(true);
  }

  function selectDrawerTab(tab: DrawerTab): void {
    drawerTab = chooseDrawerTab(prefs, tab);
  }

  /** A key, a glossary request or the rail brings a tab forward, opening the drawer for now if it is folded. */
  function reveal(tab: DrawerTab): void {
    selectDrawerTab(tab);
    if (!isDrawerOpen) drawerPeek = true;
  }

  /** A ribbon or the fold button: the player's own choice, remembered over the width. */
  function setDrawerByHand(open: boolean, tab?: DrawerTab): void {
    if (tab) selectDrawerTab(tab);
    drawerChoice = chooseDrawerOpen(prefs, open);
    drawerPeek = false;
  }

  function closeWizard(): void {
    router.back(campaignId === null ? SHELF : stageRoute(campaignId));
  }

  /** The settings page's link to the gallery; a modified click still opens it elsewhere. */
  function followGallery(event: MouseEvent): void {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    router.go({ name: 'gallery' });
  }

  function toggleSettings(): void {
    if (route.name === 'settings') router.back(campaignId === null ? SHELF : stageRoute(campaignId));
    else router.go({ name: 'settings' });
  }

  $effect(() => () => router.stop());

  $effect(() => {
    const id = campaignId;
    if (inGallery) return;
    if (id === null) {
      prefs.write('campaign', null);
      // While the wizard is up it owns the screen: no polling, no auto-pick behind it.
      if (!onShelf) return;
      return watchCampaigns((list) => {
        const auto = autoPickId(campaigns, list);
        campaigns = list;
        if (auto !== null) router.go(stageRoute(auto));
      });
    }
    prefs.write('campaign', id);
    getGlossary(id)
      .then((list) => (glossary = list))
      .catch(() => (glossary = []));
    return connectLive(store, id);
  });

  /** A route naming a campaign held neither among the stories nor the skirmish saves, on first load or later, lands on the shelf by replace. */
  $effect(() => {
    const id = campaignId;
    if (id === null || inGallery) return;
    let live = true;
    // The skirmish list never rejects, so a failed skirmish route leaves the stories to decide alone.
    Promise.all([getCampaigns(), loadSkirmishIds()])
      .then(([list, skirmishes]) => {
        const held = list.filter((campaign) => !campaign.deleted_at).map((campaign) => campaign.id);
        if (live && campaignGone(routeCampaign(router.current), held, skirmishes)) router.replace(SHELF);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  });

  /** The open reaction cards come with the page and again on every reconnect, beside the events that raise and drop them. */
  $effect(() => {
    const id = campaignId;
    if (id === null || inGallery || store.status !== 'live') return;
    void store.loadReactions(id);
  });

  /** A skirmish save reads its listing on open and again when its fight ends, for the record and another go. */
  $effect(() => {
    const id = campaignId;
    const status = battle?.encounter.status ?? null;
    if (id === null || inGallery || !isSkirmish) return;
    void status;
    let live = true;
    getSkirmishes()
      .then((list) => {
        if (live) skirmishes = list.skirmishes;
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  });

  $effect(() => {
    const name = store.snapshot?.campaign.name;
    document.title = name ? strings.shell.windowTitle(name) : strings.shell.appName;
  });

  $effect(() => {
    if (inGallery) return;
    getPortraitStatus()
      .then((status) => (portraitsEnabled = status.enabled))
      .catch(() => (portraitsEnabled = false));
  });

  /** A monster without its own portrait_path asks for its creature portrait once, and again after an upload. */
  $effect(() => {
    const id = campaignId;
    void portraitVersion();
    if (id === null || inGallery) return;
    for (const combatant of battle?.combatants ?? []) {
      if (combatant.character_id === null && combatant.portrait_path === null) {
        wantCreaturePortrait(id, creatureName(combatant.name));
      }
    }
  });
</script>

<svelte:window {onkeydown} bind:innerWidth />

{#snippet closingCard()}
  <ClosingCard said={closingSaid} choices={closingChoices({ skirmishId: skirmish?.id ?? null, hasCheckpoint })} onchoose={afterFight} />
{/snippet}

{#snippet scene()}
  {#if (inCombat || ended) && battle && campaignId !== null}
    {#if inCombat}
      <div class="fight" role="group" aria-label={strings.desk.fight.label}>
        {#each FIGHT_VIEWS as option (option)}
          <button type="button" class="fight-view" aria-pressed={fight === option} onclick={() => (fight = option)}>
            {strings.desk.fight[option]}
          </button>
        {/each}
        {#if swapKey}<span class="kbd">{strings.desk.fight.key}</span>{/if}
      </div>
    {/if}
    {#if fight === 'battle' || ended}
      <Battle
        {battle}
        log={store.combat.log}
        totals={store.combat.totals}
        {campaignId}
        {portraitOf}
        {turn}
        closing={ended ? closingCard : undefined}
      />
    {:else}
      <Objectives quests={store.snapshot?.open_quests ?? []} {chapterId} />
      <Story snapshot={store.snapshot} showSecrets={store.settings.show_secrets} onrewound={() => store.resubscribe?.()} />
    {/if}
  {:else}
    {#if closedOnLoad}
      {@render closingCard()}
    {:else if store.combat.lastEnd}
      <EncounterSummary end={store.combat.lastEnd} />
    {/if}
    <Objectives quests={store.snapshot?.open_quests ?? []} {chapterId} />
    <Story snapshot={store.snapshot} showSecrets={store.settings.show_secrets} onrewound={() => store.resubscribe?.()} />
  {/if}
{/snippet}

{#if route.name === 'gallery'}
  {#await import('./gallery/Gallery.svelte') then gallery}
    <gallery.default onleave={() => router.back(SHELF)} />
  {/await}
{:else if route.name === 'new'}
  <Trail {crumbs} onnavigate={(next) => router.go(next)} />
  <NewStory onclose={closeWizard} onopen={(id) => router.replace(stageRoute(id))} />
{:else if route.name === 'skirmish'}
  <Trail {crumbs} onnavigate={(next) => router.go(next)} />
  <Skirmish onopen={(id) => router.go(stageRoute(id))} />
{:else if campaignId === null}
  <Trail {crumbs} onnavigate={(next) => router.go(next)} />
  <CampaignPicker
    {campaigns}
    onpick={(id) => router.go(stageRoute(id))}
    onrefresh={refreshCampaigns}
    onnew={() => router.go({ name: 'new' })}
    onskirmish={() => router.go({ name: 'skirmish' })}
  />
{:else}
  {@const openId = campaignId}
  <Desk drawerOpen={isDrawerOpen}>
    {#snippet top()}
      <TopBar
        snapshot={store.snapshot}
        status={store.status}
        error={store.error}
        settingsOpen={route.name === 'settings'}
        dockCount={dockCards.length}
        onbell={() => dockView?.reveal()}
        onsettings={toggleSettings}
        onswitch={() => router.go(SHELF)}
        ondeleted={() => router.replace(SHELF)}
        onnew={() => router.go({ name: 'new' })}
      />
    {/snippet}
    {#snippet rail()}
      <PartyRail
        pc={store.snapshot?.pc ?? null}
        companions={store.snapshot?.companions ?? []}
        onselect={(member) => openMember(member, { own: () => reveal('sheet'), companion: openCompanionSheet })}
      />
    {/snippet}
    {#snippet stage()}
      <Stage
        campaignId={openId}
        tab={route.name === 'stage' ? route.tab : null}
        {crumbs}
        {wide}
        onnavigate={(next) => router.go(next)}
      >
        {#if route.name === 'stage' && route.tab === 'map'}
          <RegionMapPanel campaignId={openId} version={store.codexVersion} />
        {:else if route.name === 'stage' && route.tab === 'chronicle'}
          <Chronicle recaps={store.snapshot?.story?.recaps ?? []} />
        {:else if route.name === 'page'}
          <PageView
            campaignId={openId}
            entityId={route.id}
            version={store.codexVersion}
            showSecrets={store.settings.show_secrets}
            onnavigate={(next) => router.go(next)}
            onback={() => router.back(stageRoute(openId))}
          />
        {:else if route.name === 'settings'}
          <Settings
            campaignId={openId}
            settings={store.settings}
            onchange={(settings) => {
              const spoilers = store.settings.show_secrets;
              store.setSettings(settings);
              // Secrets change what the snapshot carries: ask for a fresh one.
              if (settings.show_secrets !== spoilers) store.resubscribe?.();
            }}
          />
          <p class="gallery-link">
            <a href={buildHash({ name: 'gallery' })} onclick={(event) => followGallery(event)}>{strings.gallery.open}</a>
            <span>{strings.gallery.openNote}</span>
          </p>
        {:else}
          {@render scene()}
        {/if}
        {#snippet dock()}
          <p class="sr-only" aria-live="polite">{foughtOnSaid}</p>
          <Dock cards={dockCards} bind:this={dockView}>
            {#snippet card(first)}
              {#if first.kind === 'roll'}
                <RollPrompt
                  prompt={store.prompts}
                  cheat={store.settings.cheat_mode}
                  inspiration={store.snapshot?.pc?.inspiration === 1}
                  timeoutS={store.settings.roll_timeout_s}
                  dcDisclosure={store.settings.dc_disclosure}
                  onresolved={refreshRolls}
                />
              {:else if first.kind === 'reaction'}
                <ReactionCard reactions={store.reactions} />
              {:else if first.kind === 'death' && pc}
                <DeathCard
                  name={pc.name}
                  fightOver={!inCombat}
                  choices={deathChoices({ fightOver: !inCombat, skirmishId: skirmish?.id ?? null, hasCheckpoint })}
                  onchoose={afterFight}
                  onkeep={keepLastWords}
                />
              {:else if first.kind === 'tip'}
                {@const tip = first.key.slice('tip:'.length) as TipId}
                <TipCard {tip} ondismiss={() => dismissTip(tip)} onoff={tipsAllOff} />
              {:else if first.kind === 'decision'}
                <DecisionDialog
                  decisions={store.decisions}
                  timeoutS={store.settings.roll_timeout_s}
                  onresolved={() => store.resubscribe?.()}
                />
              {/if}
            {/snippet}
          </Dock>
        {/snippet}
      </Stage>
    {/snippet}
    {#snippet drawer()}
      <Drawer
        open={isDrawerOpen}
        tab={drawerTab}
        onselect={selectDrawerTab}
        onopen={(tab) => setDrawerByHand(true, tab)}
        onfold={() => setDrawerByHand(false)}
      >
        <div class="pane" hidden={drawerTab !== 'sheet'}>
          <CharacterSheet
            pc={store.snapshot?.pc ?? null}
            draft={store.snapshot?.character_draft ?? null}
            {concentration}
            cheat={store.settings.cheat_mode}
            portraitsOff={!portraitsEnabled}
            encumbranceOff={store.settings.encumbrance === 'off'}
            xpMode={store.settings.xp_mode}
          />
          <Companions companions={store.snapshot?.companions ?? []} />
          <PlayProfile campaignId={openId} characterId={store.snapshot?.pc?.id ?? null} version={store.progressionVersion} />
        </div>
        {#if drawerTab === 'journal' && store.snapshot}
          <div class="pane">
            <Journal
              campaignId={openId}
              entries={store.snapshot.journal ?? []}
              chapter={store.snapshot.story?.chapter ?? null}
              recaps={store.snapshot.story?.recaps ?? []}
            />
          </div>
        {/if}
        <!-- The codex and the glossary stay mounted: the glossary keeps listening for "/" and the codex keeps its place. -->
        <div class="pane" hidden={drawerTab !== 'codex'}>
          <Codex campaignId={openId} version={store.codexVersion} showSecrets={store.settings.show_secrets} />
        </div>
        <div class="pane" hidden={drawerTab !== 'rules'}>
          <Glossary entries={glossary} {chapterId} onrequest={() => reveal('rules')} />
          <Library campaignId={openId} version={store.progressionVersion} />
        </div>
        <div class="pane" hidden={drawerTab !== 'dice'}>
          <DiceLog rolls={store.rolls} cheat={store.settings.cheat_mode} />
        </div>
        {#if drawerTab === 'world' && isDrawerOpen}
          <div class="pane">
            <WorldPanel campaignId={openId} version={store.codexVersion} />
          </div>
        {/if}
      </Drawer>
    {/snippet}
  </Desk>
{/if}

<!-- The gallery mounts its own three, on fixtures; two of each would open twice. -->
{#if !inGallery}
  <LevelUp
    characterId={store.snapshot?.pc?.id ?? null}
    version={store.progressionVersion}
    onapplied={() => store.resubscribe?.()}
  />
  <CompanionSheet
    snapshot={store.snapshot}
    portraitsOff={!portraitsEnabled}
    encumbranceOff={store.settings.encumbrance === 'off'}
    xpMode={store.settings.xp_mode}
  />
  <Lightbox />
{/if}

<style>
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
    border: 0;
  }

  .pane {
    display: flex;
    flex-direction: column;
    gap: 1.5rem;
  }

  .pane[hidden] {
    display: none;
  }

  .gallery-link {
    display: flex;
    flex-wrap: wrap;
    gap: 0.25rem 0.75rem;
    margin: 1.5rem 0 0;
    padding-top: 0.75rem;
    border-top: 1px solid var(--line);
    color: var(--ink-2);
    font-family: var(--font-ui);
    font-size: 0.85rem;
  }

  .fight {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    padding-bottom: 0.35rem;
    border-bottom: 1px solid var(--line);
  }

  .fight-view {
    padding: 0.1rem 0.4rem;
    color: var(--ink-2);
    border: none;
    border-bottom: 2px solid transparent;
  }

  /* The view on show is underlined and heavier, not only coloured. */
  .fight-view[aria-pressed='true'] {
    color: var(--ink);
    font-weight: 600;
    border-bottom-color: var(--accent);
  }

  .kbd {
    margin-left: auto;
    font: 500 0.7rem/1 var(--font-num);
    color: var(--ink-2);
    border: 1px solid var(--line-strong);
    border-bottom-width: 2px;
    border-radius: 4px;
    padding: 0.12rem 0.3rem;
  }
</style>
