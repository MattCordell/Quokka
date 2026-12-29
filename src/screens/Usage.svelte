<script lang="ts">
  import { Nem12ParseError, parseNem12 } from '../lib/nem12';
  import type { NmiData, ParsedNem12 } from '../lib/nem12';
  import { USAGE_CATEGORIES, categoryLabel } from '../lib/mapping/types';
  import type { RegisterMapping, UsageCategory } from '../lib/mapping/types';
  import { reconcileMapping } from '../lib/mapping/reconcile';
  import { validateMapping, type MappingIssue } from '../lib/mapping/validate';
  import { saveUsage, loadMapping, saveMapping, clearAllUsage } from '../lib/storage/persistence';
  import { averageDayShape } from '../lib/usage/shape';
  import Sparkline from '../components/Sparkline.svelte';
  import Calibration from './Calibration.svelte';

  let mode = $state<'import' | 'manual'>('import');

  let error = $state<string | null>(null);
  let parsed = $state<ParsedNem12 | null>(null);
  let selectedNmi = $state<string | null>(null);
  let expandedDay = $state<Record<string, boolean>>({});

  let mapping = $state<RegisterMapping | null>(null);
  let mappingIssues = $state<MappingIssue[]>([]);
  let usageSaveWarning = $state<string | null>(null);
  let mappingSaveWarning = $state<string | null>(null);
  let confirmingClear = $state(false);

  let selected = $derived<NmiData | null>(
    parsed && selectedNmi ? (parsed.nmis.find((n) => n.nmi === selectedNmi) ?? null) : null,
  );

  // On every fresh parse (incl. re-import) of the selected NMI: persist usage (ADR-0008), then
  // reconcile against any stored Register Mapping so an unchanged re-import needs no re-prompt.
  $effect(() => {
    if (!selected) {
      mapping = null;
      mappingIssues = [];
      usageSaveWarning = null;
      mappingSaveWarning = null;
      return;
    }
    const usageResult = saveUsage(selected);
    usageSaveWarning = usageResult.ok ? null : usageResult.message;

    const stored = loadMapping(selected.nmi);
    const reconciled = reconcileMapping(stored, selected);
    mapping = reconciled;
    mappingIssues = validateMapping(selected.registers, reconciled).issues;
  });

  async function onFileChange(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = ''; // allow re-selecting the same file to retry after an error
    if (!file) return;

    error = null;
    parsed = null;
    selectedNmi = null;
    expandedDay = {};
    confirmingClear = false;

    try {
      const text = await file.text();
      parsed = parseNem12(text);
      // ADR-0010: a multi-NMI file requires an explicit choice; a single NMI needs no prompt.
      selectedNmi = parsed.nmis.length === 1 ? parsed.nmis[0].nmi : null;
    } catch (e) {
      error = e instanceof Nem12ParseError ? e.message : `Unexpected error: ${String(e)}`;
    }
  }

  function toggleDay(key: string) {
    expandedDay = { ...expandedDay, [key]: !expandedDay[key] };
  }

  function setCategory(registerId: string, category: UsageCategory) {
    if (!mapping || !selected) return;
    const next: RegisterMapping = {
      ...mapping,
      registers: { ...mapping.registers, [registerId]: category },
    };
    mapping = next;
    mappingIssues = validateMapping(selected.registers, next).issues;

    // Persist regardless of validation issues: a mismatched interval length is a warning, not
    // a rejection of the user's choice, and losing it on the next reload/re-import would
    // silently revert their mapping.
    const saveResult = saveMapping(next);
    mappingSaveWarning = saveResult.ok ? null : saveResult.message;
  }

  function clearUsageData() {
    clearAllUsage({ includeMapping: true });
    parsed = null;
    selectedNmi = null;
    expandedDay = {};
    mapping = null;
    mappingIssues = [];
    usageSaveWarning = null;
    mappingSaveWarning = null;
    confirmingClear = false;
  }
</script>

<section class="stack loose">
  <h2>Usage data</h2>

  <div class="subtabs">
    <button
      type="button"
      aria-current={mode === 'import' ? 'true' : undefined}
      onclick={() => (mode = 'import')}
    >
      Import interval data
    </button>
    <button
      type="button"
      aria-current={mode === 'manual' ? 'true' : undefined}
      onclick={() => (mode = 'manual')}
    >
      Enter single bill
    </button>
  </div>

  {#if mode === 'manual'}
    <Calibration />
  {:else}
    <div class="card stack">
      <p>
        Upload a NEM12 interval-data export (.csv) to inspect its registers. Then choose a usage
        category for each one, so Quokka knows how to price it.
      </p>

      <label class="field">
        NEM12 file
        <input type="file" accept=".csv,text/csv" onchange={onFileChange} />
      </label>
    </div>

    {#if error}
      <p class="error" role="alert">{error}</p>
    {/if}

    {#if usageSaveWarning}
      <p class="error" role="alert">Could not save usage on this device: {usageSaveWarning}</p>
    {/if}

    {#if mappingSaveWarning}
      <p class="error" role="alert">
        Could not save Register Mapping on this device: {mappingSaveWarning}
      </p>
    {/if}

    {#if parsed && parsed.nmis.length === 0}
      <p class="empty" role="alert">
        No registers found in this file. Choose a NEM12 interval-data export (.csv) instead.
      </p>
    {/if}

    {#if parsed && parsed.multipleNmis}
      <fieldset>
        <legend>
          This file contains multiple NMIs — pick one to inspect (never merged, ADR-0010)
        </legend>
        <div class="options">
          {#each parsed.nmis as nmi (nmi.nmi)}
            <label class="option">
              <input
                type="radio"
                name="nmi"
                value={nmi.nmi}
                checked={selectedNmi === nmi.nmi}
                onchange={() => (selectedNmi = nmi.nmi)}
              />
              {nmi.nmi} ({nmi.registers.length} register{nmi.registers.length === 1 ? '' : 's'})
            </label>
          {/each}
        </div>
      </fieldset>
    {/if}

    {#if selected}
      <div class="card stack">
        <div>
          <h3>NMI {selected.nmi}</h3>
          <p class="note">
            {selected.firstDate} &ndash; {selected.lastDate} ({selected.dayCount} days)
          </p>
        </div>

        <!-- svelte-ignore a11y_no_noninteractive_tabindex (keyboard users need to scroll it) -->
        <div class="table-scroll" role="region" aria-label="Registers" tabindex="0">
          <table>
            <thead>
              <tr>
                <th>Register</th>
                <th>Meter serial</th>
                <th>UOM</th>
                <th>Interval length</th>
                <th>Days</th>
                <th>Date range</th>
                <th class="number">Total kWh</th>
                <th>Shape</th>
                <th>Usage category</th>
                <th><span class="sr-only">Preview</span></th>
              </tr>
            </thead>
            <tbody>
              {#each selected.registers as register (`${register.registerId}/${register.nmiSuffix}`)}
                {@const key = `${selected.nmi}/${register.registerId}/${register.nmiSuffix}`}
                {@const firstDay = register.days[0]}
                {@const lastDay = register.days[register.days.length - 1]}
                {@const shape = averageDayShape(register)}
                <tr>
                  <td>{register.registerId}</td>
                  <td>{register.meterSerial}</td>
                  <td>{register.uom}</td>
                  <td>{register.intervalLength} min</td>
                  <td>{register.days.length}</td>
                  <td class="range">{firstDay?.date} &ndash; {lastDay?.date}</td>
                  <td class="number">{register.totalKwh.toFixed(2)}</td>
                  <td><Sparkline values={shape} /></td>
                  <td>
                    <label>
                      <span class="sr-only">Usage category for {register.registerId}</span>
                      <select
                        value={mapping?.registers[register.registerId] ?? 'Ignore'}
                        onchange={(e) =>
                          setCategory(
                            register.registerId,
                            (e.currentTarget as HTMLSelectElement).value as UsageCategory,
                          )}
                      >
                        {#each USAGE_CATEGORIES as category (category)}
                          <option value={category}>{categoryLabel(category)}</option>
                        {/each}
                      </select>
                    </label>
                  </td>
                  <td>
                    {#if firstDay}
                      <button type="button" onclick={() => toggleDay(key)}>
                        {expandedDay[key] ? 'Hide' : 'Preview'}
                        {firstDay.date}
                      </button>
                    {/if}
                  </td>
                </tr>
                {#if firstDay && expandedDay[key]}
                  <tr>
                    <td colspan="10">
                      <!-- svelte-ignore a11y_no_noninteractive_tabindex (keyboard users need to scroll it) -->
                      <div
                        class="readings"
                        role="region"
                        aria-label="Readings for {register.registerId} on {firstDay.date}"
                        tabindex="0"
                      >
                        <code>{firstDay.values.map((v) => v.toFixed(4)).join(', ')}</code>
                      </div>
                    </td>
                  </tr>
                {/if}
              {/each}
            </tbody>
          </table>
        </div>

        {#if mappingIssues.length > 0}
          <p class="error" role="alert">
            Register Mapping has issues: {mappingIssues.map((issue) => issue.message).join(' ')}
          </p>
        {:else if mapping}
          <p role="status">
            Register Mapping confirmed. Next, see your plans ranked on the Compare tab.
          </p>
        {/if}
      </div>
    {/if}

    {#if parsed}
      <div class="stack">
        {#if confirmingClear}
          <p class="banner" role="alert">
            This removes all stored usage and Register Mappings for every NMI on this device.
            Clearing browser data loses everything regardless — usage never leaves your browser.
          </p>
          <div class="actions">
            <button type="button" class="danger solid" onclick={clearUsageData}>
              Confirm clear
            </button>
            <button type="button" onclick={() => (confirmingClear = false)}>Cancel</button>
          </div>
        {:else}
          <div class="actions">
            <button type="button" class="danger" onclick={() => (confirmingClear = true)}>
              Clear my usage data
            </button>
          </div>
        {/if}
      </div>
    {/if}
  {/if}
</section>

<style>
  .subtabs {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
  }

  .subtabs button {
    border-radius: var(--radius-pill);
  }

  .subtabs button[aria-current='true'] {
    border-color: var(--color-accent);
    background: var(--color-accent-soft);
    /* A second, inner line, so the current choice does not depend on colour. */
    box-shadow: inset 0 0 0 1px var(--color-accent);
    font-weight: 700;
  }

  /* Tight enough for all ten columns to fit on a desktop: only headings and date ranges wrap. */
  th,
  td {
    padding: var(--space-2);
  }

  td:not(.range) {
    white-space: nowrap;
  }

  .number {
    text-align: right;
    font-variant-numeric: tabular-nums;
  }

  .readings {
    max-height: 8rem;
    overflow-y: auto;
    white-space: pre-wrap;
    word-break: break-all;
  }
</style>
