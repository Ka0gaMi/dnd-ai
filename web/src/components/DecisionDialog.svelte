<script module lang="ts">
  import { ApiError, resolveDecision } from '../lib/api';
  import { buildDecisionEdit, type DecisionChoice, type DecisionStore } from '../lib/decisions.svelte';

  type Resolve = typeof resolveDecision;

  function fail(decisions: DecisionStore, problem: unknown): void {
    if (problem instanceof ApiError && problem.status === 409) {
      decisions.alreadyAnswered();
      return;
    }
    decisions.fail(problem instanceof Error ? problem.message : String(problem));
  }

  /** Accept or Reject: sends the answer for the card on screen; a reply for a card that has moved on is dropped. */
  export async function answerDecision(
    decisions: DecisionStore,
    choice: DecisionChoice,
    onresolved: () => void,
    resolve: Resolve = resolveDecision,
  ): Promise<void> {
    const current = decisions.current;
    if (!current || decisions.busy) return;
    decisions.start();
    try {
      const result = await resolve(current.id, choice);
      if (decisions.current?.id === current.id) decisions.showResult(result);
      onresolved();
    } catch (problem) {
      if (decisions.current?.id === current.id) fail(decisions, problem);
    }
  }

  /** "Edit" sends the numbers the player typed; the server prices them again before applying. */
  export async function answerEdited(
    decisions: DecisionStore,
    onresolved: () => void,
    resolve: Resolve = resolveDecision,
  ): Promise<void> {
    const current = decisions.current;
    if (!current || decisions.busy) return;
    const edited = buildDecisionEdit(current, decisions.edit);
    if ('error' in edited) {
      decisions.fail(edited.error);
      return;
    }
    decisions.start();
    try {
      const result = await resolve(current.id, 'edit', edited.edits);
      if (decisions.current?.id === current.id) decisions.showResult(result);
      onresolved();
    } catch (problem) {
      if (decisions.current?.id === current.id) fail(decisions, problem);
    }
  }
</script>

<script lang="ts">
  import PowerReport from './PowerReport.svelte';
  import {
    decisionNumericFields,
    decisionTitle,
    type HomebrewDecisionPayload,
    type HomebrewSpellPayload,
    type HomebrewSubclassPayload,
  } from '../lib/decisions.svelte';
  import { clauseStatusChip, mechanicsWords, spellEffectWords, spellHeader, type ClauseStatus } from '../lib/progression';
  import { secondsLeft } from '../lib/rollprompt.svelte';
  import CardFrame from '../shell/CardFrame.svelte';
  import { strings } from '../shell/strings';

  let {
    decisions,
    timeoutS,
    onresolved,
  }: {
    decisions: DecisionStore;
    timeoutS: number;
    /** Accepted homebrew goes on the sheet: the window asks for a fresh snapshot. */
    onresolved: () => void;
  } = $props();

  const words = strings.decision;
  /** Ties the number boxes in the body to the Accept edited button in the actions. */
  const formId = $props.id();

  let now = $state(Date.now());

  /** Subclass features come in bundles at these four levels, and only these four. */
  const SUBCLASS_LEVELS = ['3', '6', '10', '14'];

  /** The statuses the engine sends; a row carrying anything else is one this card cannot label. */
  const CLAUSE_RUN_STATUSES: Array<ClauseStatus['status']> = ['runs', 'planned', 'reminds'];

  const decision = $derived(decisions.current);
  const fields = $derived(decision ? decisionNumericFields(decision) : []);
  const left = $derived(decision ? secondsLeft(decision, timeoutS, now) : 0);
  /** What the engine will do with each clause: the server's words, and nothing for a row this card cannot label. */
  const clauses = $derived(decision ? proposalClauses(decision.payload) : []);

  /** A row this card can render: a status it knows and reasons it can join. */
  function isClauseStatus(row: unknown): row is ClauseStatus {
    if (typeof row !== 'object' || row === null) return false;
    const candidate = row as { describe?: unknown; status?: unknown; reasons?: unknown };
    return (
      typeof candidate.describe === 'string' &&
      CLAUSE_RUN_STATUSES.includes(candidate.status as ClauseStatus['status']) &&
      Array.isArray(candidate.reasons) &&
      candidate.reasons.every((reason) => typeof reason === 'string')
    );
  }

  function proposalClauses(payload: unknown): ClauseStatus[] {
    const sent = (payload as { clause_status?: unknown } | null)?.clause_status;
    return Array.isArray(sent) ? sent.filter(isClauseStatus) : [];
  }

  const answer = (choice: DecisionChoice): Promise<void> => answerDecision(decisions, choice, onresolved);
  const acceptEdited = (): Promise<void> => answerEdited(decisions, onresolved);

  /** An answered card shows its confirmation briefly and then closes on its own. */
  $effect(() => {
    if (!decision || decisions.phase !== 'answered') return;
    const timer = setTimeout(() => decisions.dismiss(), 4000);
    return () => clearTimeout(timer);
  });

  /** The DM waits as long as they wait for a roll, then carries on; the card does not go away. */
  $effect(() => {
    if (!decision || decisions.phase === 'answered' || decisions.timedOut) return;
    const waiting = decision;
    const tick = (): void => {
      now = Date.now();
      if (secondsLeft(waiting, timeoutS, now) === 0) decisions.markTimedOut();
    };
    const timer = setInterval(tick, 1000);
    now = Date.now();
    return () => clearInterval(timer);
  });
</script>

{#if decision}
  {#snippet more()}
    {#if decision.kind === 'homebrew_subclass'}
      {@const payload = decision.payload as HomebrewSubclassPayload}
      <p class="prose">{payload.schema.flavour_text}</p>
      {#if payload.justification}<blockquote class="prose muted">{payload.justification}</blockquote>{/if}
      {#each SUBCLASS_LEVELS as level (level)}
        {@const features = payload.schema.features[level] ?? []}
        {@const bundle = payload.report.bundles.find((b) => String(b.level) === level)}
        <div class="bundle">
          <h3 class="label">{words.level(level)}</h3>
          {#if features.length === 0}
            <p class="muted note">{words.nothingAtLevel}</p>
          {:else}
            {#each features as feature (feature.name)}
              <div class="feature">
                <span class="feature-name">{feature.name}</span>
                <p class="prose muted">{feature.text}</p>
                {#if feature.mechanics}
                  <ul class="mechanics">
                    {#each mechanicsWords(feature.mechanics) as word, index (index)}
                      <li>{word}</li>
                    {/each}
                  </ul>
                {/if}
              </div>
            {/each}
          {/if}
          {#if bundle}
            <PowerReport
              report={{
                budget_used: bundle.budget_used,
                budget_allowed: bundle.budget_allowed,
                items: bundle.items,
                verdict: bundle.verdict,
                text: '',
              }}
              open={bundle.verdict === 'over_budget'}
            />
          {/if}
        </div>
      {/each}
    {:else if decision.kind === 'homebrew_spell'}
      {@const payload = decision.payload as HomebrewSpellPayload}
      <p class="spell-head">{spellHeader(payload.schema)}</p>
      <p class="prose">{spellEffectWords(payload.schema.effect)}</p>
      <p class="prose muted">{payload.schema.text}</p>
      {#if payload.justification}<blockquote class="prose muted">{payload.justification}</blockquote>{/if}
      <PowerReport report={payload.report} open={payload.report.verdict === 'over_budget'} />
    {:else}
      {@const payload = decision.payload as HomebrewDecisionPayload}
      {@const mechanics = mechanicsWords(payload.mechanics)}
      <p class="prose">{payload.text}</p>

      {#if mechanics.length > 0}
        <ul class="mechanics">
          {#each mechanics as word, index (index)}
            <li>{word}</li>
          {/each}
        </ul>
      {/if}

      {#if payload.justification}
        <blockquote class="prose muted">{payload.justification}</blockquote>
      {/if}

      <PowerReport report={payload.report} open={payload.report.verdict === 'over_budget'} />
    {/if}

    <!-- Each clause's status in the server's own words: clause_status rides beside the payload. -->
    {#if clauses.length > 0}
      <div class="clauses" aria-label={words.clauseStatus}>
        {#each clauses as clause, index (index)}
          {@const status = clauseStatusChip(clause.status)}
          <div class="clause">
            <span class="chip {status.tone}">{status.label}</span>
            <span>{clause.describe}</span>
            {#if clause.reasons.length > 0}<span class="clause-reason">{clause.reasons.join(' ')}</span>{/if}
          </div>
        {/each}
      </div>
    {/if}

    {#if decisions.timedOut && decisions.phase !== 'answered'}
      <p class="muted note">{words.timedOut}</p>
    {/if}
    {#if decisions.note}<p class="muted note">{decisions.note}</p>{/if}
    {#if decisions.error}<p class="chip bad">{decisions.error}</p>{/if}

    {#if decisions.phase === 'editing'}
      <form
        id={formId}
        class="edit"
        onsubmit={(event) => {
          event.preventDefault();
          acceptEdited();
        }}
      >
        {#each fields as field (field.key)}
          <label>
            <span class="label">{field.label}</span>
            <input
              type="number"
              min={field.min}
              max={field.max}
              value={decisions.edit[field.key] ?? String(field.value)}
              aria-label={field.label}
              oninput={(event) => (decisions.edit[field.key] = event.currentTarget.value)}
            />
          </label>
        {/each}
        {#if fields.length === 0}
          <p class="muted note">{words.noNumbers}</p>
        {/if}
      </form>
    {/if}
  {/snippet}

  {#snippet actions()}
    {#if decisions.phase === 'answered'}
      <div class="closing">
        <button type="button" onclick={() => decisions.dismiss()}>{words.close}</button>
      </div>
    {:else if decisions.phase === 'editing'}
      <div class="edit-actions">
        <button type="submit" form={formId} class="go" disabled={decisions.busy || fields.length === 0}>{words.acceptEdited}</button>
        <button type="button" onclick={() => decisions.cancelEdit()}>{words.cancel}</button>
      </div>
    {:else}
      <div class="buttons">
        <button type="button" class="go" disabled={decisions.busy} onclick={() => answer('accept')}>{words.accept}</button>
        <button type="button" disabled={decisions.busy} onclick={() => answer('reject')}>{words.reject}</button>
        <button type="button" disabled={decisions.busy} onclick={() => decisions.startEdit()}>{words.edit}</button>
      </div>
    {/if}
  {/snippet}

  <section class="decision">
    <CardFrame
      kind={words.kind}
      seconds={decisions.phase === 'asking' && !decisions.timedOut ? left : null}
      what={decisionTitle(decision)}
      body={more}
      {actions}
    />
  </section>
{/if}

<style>
  .decision :global(.cf-more) {
    display: grid;
    gap: 0.4rem;
  }

  p {
    margin: 0;
  }

  .mechanics {
    list-style: none;
    margin: 0;
    padding: 0;
    font-family: var(--font-mono);
    font-size: var(--t-13);
    color: var(--ink-muted);
  }

  .bundle {
    display: grid;
    gap: 0.3rem;
    padding: 0.35rem 0;
    border-top: 1px solid var(--rule);
  }

  .feature {
    display: grid;
    gap: 0.1rem;
  }

  .feature-name {
    font-weight: 500;
  }

  .spell-head {
    margin: 0;
    font-family: var(--font-mono);
    font-size: var(--t-13);
    color: var(--ink-muted);
  }

  blockquote {
    margin: 0;
    padding-left: 0.5rem;
    border-left: 1px solid var(--rule);
    font-size: var(--t-13);
    font-style: italic;
  }

  .clauses {
    display: grid;
    gap: 0.2rem;
    margin: 0.25rem 0;
    font-size: var(--t-13);
  }

  .clause {
    display: flex;
    flex-wrap: wrap;
    align-items: baseline;
    gap: 0.35rem;
  }

  .clause-reason {
    color: var(--ink-faint);
  }

  .note {
    font-size: var(--t-13);
  }

  .edit {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.4rem;
  }

  .edit label {
    display: inline-flex;
    align-items: center;
    gap: 0.3rem;
  }

  .edit input {
    width: 4rem;
    font-family: var(--font-mono);
    font-size: var(--t-13);
    color: var(--ink);
    background: var(--surface);
    border: 1px solid var(--rule);
    padding: 0.1rem 0.3rem;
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
</style>
