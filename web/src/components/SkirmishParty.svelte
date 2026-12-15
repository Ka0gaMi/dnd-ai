<script lang="ts">
  import type { OwnCharacter, PartyFrom } from '../lib/skirmish';
  import { strings } from '../shell/strings';

  let {
    characters,
    partyFrom,
    onchange,
  }: {
    characters: OwnCharacter[];
    /** Null: the scenario's own party. */
    partyFrom: PartyFrom | null;
    onchange: (partyFrom: PartyFrom | null) => void;
  } = $props();

  const words = strings.skirmish.party;
  const id = $props.id();

  const chosen = $derived(characters.find((c) => c.character_id === partyFrom?.character_id) ?? null);

  /** A character brings every companion it travels with until the player unticks one. */
  function pick(value: string): void {
    const found = characters.find((c) => String(c.character_id) === value);
    onchange(found ? { character_id: found.character_id, companion_ids: found.companions.map((m) => m.character_id) } : null);
  }

  function toggle(companionId: number, on: boolean): void {
    if (!partyFrom) return;
    const rest = partyFrom.companion_ids.filter((other) => other !== companionId);
    onchange({ ...partyFrom, companion_ids: on ? [...rest, companionId] : rest });
  }
</script>

<section class="party" aria-labelledby="{id}-heading">
  <h4 id="{id}-heading" class="sub">{words.heading}</h4>
  {#if characters.length === 0}
    <p class="empty">{words.none}</p>
  {:else}
    <label class="field">
      <span class="label">{words.choose}</span>
      <select value={partyFrom ? String(partyFrom.character_id) : ''} onchange={(event) => pick(event.currentTarget.value)}>
        <option value="">{words.scenarioParty}</option>
        {#each characters as character (character.character_id)}
          <option value={String(character.character_id)}>
            {words.option(character.name, character.level, character.class, character.campaign_name)}
          </option>
        {/each}
      </select>
    </label>
    {#if chosen && partyFrom}
      {#if chosen.companions.length > 0}
        <fieldset>
          <legend class="label">{words.companions}</legend>
          {#each chosen.companions as companion (companion.character_id)}
            <label class="check">
              <input
                type="checkbox"
                checked={partyFrom.companion_ids.includes(companion.character_id)}
                onchange={(event) => toggle(companion.character_id, event.currentTarget.checked)}
              />
              <span>{words.companion(companion.name, companion.level, companion.class)}</span>
            </label>
          {/each}
        </fieldset>
      {:else}
        <p class="empty">{words.noCompanions}</p>
      {/if}
    {/if}
    <p class="copy">{words.copy}</p>
  {/if}
</section>

<style>
  .party {
    display: grid;
    gap: 0.5rem;
    align-content: start;
    min-width: 0;
  }

  .sub {
    font-size: var(--t-15);
    color: var(--ink);
  }

  .field {
    display: grid;
    gap: 0.2rem;
    min-width: 0;
  }

  select {
    font: inherit;
    width: 100%;
    max-width: 100%;
    color: var(--ink);
    background: var(--surface-raised);
    border: 1px solid var(--rule);
    padding: 0.25rem 0.4rem;
  }

  fieldset {
    display: grid;
    gap: 0.25rem;
    margin: 0;
    padding: 0.4rem 0.6rem 0.5rem;
    border: 1px solid var(--rule);
    min-width: 0;
  }

  .check input {
    accent-color: var(--accent);
  }

  .check {
    display: flex;
    align-items: baseline;
    gap: 0.45rem;
    overflow-wrap: anywhere;
  }

  .copy {
    margin: 0;
    padding-left: 0.6rem;
    border-left: 3px solid var(--accent);
    font-size: var(--t-13);
    color: var(--ink-muted);
  }

  .empty {
    margin: 0;
    font-size: var(--t-13);
  }
</style>
