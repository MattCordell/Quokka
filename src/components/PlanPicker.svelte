<script lang="ts">
  import { onDestroy } from 'svelte';
  import {
    latestOnly,
    loadPlanList,
    loadPlanVersions,
    retryPlanVersions,
    type Distributor,
    type DistributorGroup,
    type PlanVersion,
  } from '../lib/cdr/planList';
  import RetailerPicker from './RetailerPicker.svelte';

  interface Props {
    /** True while a plan is being imported. */
    busy: boolean;
    onchoose: (planId: string, brandPath: string) => void;
  }

  let { busy, onchoose }: Props = $props();

  const AREAS: Record<Distributor, string> = {
    Energex: 'Energex: South East Queensland',
    Ergon: 'Ergon: regional Queensland',
  };

  type ListState =
    | { status: 'idle' }
    | { status: 'loading' }
    | { status: 'error'; message: string }
    | { status: 'ready'; brandPath: string; groups: DistributorGroup[]; warning: string | null };

  let list = $state.raw<ListState>({ status: 'idle' });
  let nameKey = $state('');
  // Null while the details of the chosen name are loading, or when they are not needed.
  let versions = $state.raw<PlanVersion[] | null>(null);
  let loaded = $state(0);
  // How many versions are being fetched again; 0 when no retry is running.
  let retrying = $state(0);
  let planId = $state('');

  const listRequests = latestOnly();
  const versionRequests = latestOnly();

  const keyOf = (distributor: Distributor, name: string) => `${distributor}|${name}`;

  let selected = $derived.by(() => {
    if (list.status !== 'ready') return null;
    for (const group of list.groups) {
      const found = group.names.find((n) => keyOf(group.distributor, n.name) === nameKey);
      if (found) return found;
    }
    return null;
  });

  function clearName() {
    versionRequests.cancel();
    nameKey = '';
    versions = null;
    retrying = 0;
    planId = '';
  }

  function clearList() {
    listRequests.cancel();
    clearName();
    list = { status: 'idle' };
  }

  async function showPlans(brandPath: string) {
    clearList();
    const signal = listRequests.start();
    list = { status: 'loading' };
    const result = await loadPlanList(brandPath, undefined, signal);
    if (signal.aborted) return;
    list = result.ok
      ? { status: 'ready', brandPath, groups: result.groups, warning: result.warning }
      : { status: 'error', message: result.message };
  }

  async function selectName() {
    versionRequests.cancel();
    versions = null;
    retrying = 0;
    planId = '';
    if (list.status !== 'ready' || !selected || selected.planIds.length === 1) return;

    const signal = versionRequests.start();
    loaded = 0;
    const found = await loadPlanVersions(list.brandPath, selected.planIds, {
      signal,
      onProgress: (done) => {
        if (!signal.aborted) loaded = done;
      },
    });
    if (!signal.aborted) versions = found;
  }

  // The listed versions and the user's choice stay while the failed ones are fetched again.
  async function retryFailed() {
    if (list.status !== 'ready' || versions === null) return;
    const signal = versionRequests.start();
    loaded = 0;
    retrying = versions.filter((v) => !v.loaded).length;
    const found = await retryPlanVersions(list.brandPath, versions, {
      signal,
      onProgress: (done) => {
        if (!signal.aborted) loaded = done;
      },
    });
    if (signal.aborted) return;
    versions = found;
    retrying = 0;
  }

  function importPlan(event: SubmitEvent) {
    event.preventDefault();
    if (busy || list.status !== 'ready' || !selected) return;
    const chosen = selected.planIds.length === 1 ? selected.planIds[0] : planId;
    if (chosen) onchoose(chosen, list.brandPath);
  }

  onDestroy(() => {
    listRequests.cancel();
    versionRequests.cancel();
  });
</script>

<div class="plan-picker stack">
  <h4>Or choose from a retailer's list</h4>
  <RetailerPicker
    label="List plans from"
    buttonText="Show plans"
    note="Lists the retailer's current Queensland household plans on Energy Made Easy."
    busy={false}
    onchoose={showPlans}
    onselect={clearList}
  />

  <div aria-live="polite">
    {#if list.status === 'loading'}
      <p>Loading plans…</p>
    {:else if list.status === 'error'}
      <p class="error" role="alert">{list.message}</p>
    {:else if list.status === 'ready'}
      {#if list.warning}
        <p class="note">{list.warning}</p>
      {/if}
      {#if list.groups.length === 0}
        <p>
          This retailer lists no current Queensland household plans on Energy Made Easy. You can
          still enter the plan manually below.
        </p>
      {/if}
    {/if}
  </div>

  {#if list.status === 'ready' && list.groups.length > 0}
    <form class="stack" onsubmit={importPlan}>
      <label class="field">
        Plan on the list
        <select bind:value={nameKey} onchange={selectName}>
          <option value="" disabled>Choose a plan name</option>
          {#each list.groups as group (group.distributor)}
            <optgroup label={AREAS[group.distributor]}>
              {#each group.names as entry (entry.name)}
                <option value={keyOf(group.distributor, entry.name)}>
                  {entry.name}{entry.planIds.length > 1
                    ? ` (${entry.planIds.length} versions)`
                    : ''}
                </option>
              {/each}
            </optgroup>
          {/each}
        </select>
      </label>
      <p class="note">Your electricity bill names your distributor.</p>

      <!-- Always in the page, so a screen reader hears it change. -->
      <p class="progress" aria-live="polite">
        {#if selected && selected.planIds.length > 1}
          {versions === null
            ? `Loading versions: ${loaded} of ${selected.planIds.length}…`
            : retrying > 0
              ? `Trying again: ${loaded} of ${retrying}…`
              : `${versions.length} versions listed below.`}
        {/if}
      </p>

      {#if selected && selected.planIds.length > 1}
        {#if versions !== null}
          <fieldset>
            <legend>Which version of this plan?</legend>
            {#each versions as version (version.planId)}
              <label class="option version">
                <input type="radio" name="planVersion" value={version.planId} bind:group={planId} />
                <span>{version.label}</span>
              </label>
            {/each}
          </fieldset>
          <p class="note">
            Prices include GST. Each version ends with its Energy Made Easy plan ID.
          </p>
          {#if versions.some((v) => !v.loaded)}
            <p>
              Some details did not load.
              <button type="button" onclick={retryFailed} disabled={retrying > 0}>Try again</button>
            </p>
          {/if}
        {/if}
      {/if}

      {#if selected}
        <div class="actions">
          <button
            type="submit"
            class="primary"
            disabled={busy || (selected.planIds.length > 1 && planId === '')}
          >
            {busy ? 'Importing…' : 'Import this plan'}
          </button>
        </div>
      {/if}
    </form>
  {/if}
</div>

<style>
  .plan-picker {
    max-width: var(--width-form);
  }

  .plan-picker,
  form {
    gap: var(--space-3);
  }

  /* Stays in the page while empty, but gives back the gap it would leave. */
  .progress:empty {
    margin-top: calc(-1 * var(--space-3));
  }

  .version {
    display: flex;
    align-items: baseline;
    padding: var(--space-1) 0;
  }

  .version input {
    position: relative;
    top: 0.125rem;
  }
</style>
