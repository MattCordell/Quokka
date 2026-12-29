<script lang="ts">
  import { loadPlans } from '../lib/storage/persistence';
  import { computeCalibration, CalcError } from '../lib/calc';
  import type { ManualBillInput } from '../lib/calc';
  import type { FlatPlan } from '../lib/plan/types';
  import { formatCents } from '../lib/format';
  import { calibrationState } from './calibrationState.svelte';

  const flatPlans = loadPlans().filter((p): p is FlatPlan => p.type === 'flat_rate');

  // Defaults the plan picker to the first flat plan the first time this screen is visited,
  // without overwriting a plan the user already picked on an earlier visit (calibrationState
  // persists across tab switches).
  $effect(() => {
    if (!calibrationState.form.planId && flatPlans.length > 0) {
      calibrationState.form.planId = flatPlans[0].id;
    }
  });

  let selectedPlan = $derived(flatPlans.find((p) => p.id === calibrationState.form.planId) ?? null);

  function submitForm(event: SubmitEvent) {
    event.preventDefault();
    const form = calibrationState.form;
    calibrationState.error = null;
    calibrationState.result = null;

    if (!selectedPlan) {
      calibrationState.error = 'Select a flat-rate plan first.';
      return;
    }
    if (form.generalKwh === null || form.feedInKwh === null || form.actualDollars === null) {
      calibrationState.error = 'Fill in every required field.';
      return;
    }

    const input: ManualBillInput = {
      period: { start: form.periodStart, end: form.periodEnd },
      generalKwh: form.generalKwh,
      controlledLoadKwh: form.controlledLoadKwh,
      controlledLoadCircuits: form.controlledLoadCircuits ?? undefined,
      feedInKwh: form.feedInKwh,
      actualCents: Math.round(form.actualDollars * 100),
    };

    try {
      calibrationState.result = computeCalibration(selectedPlan, input);
    } catch (e) {
      calibrationState.error =
        e instanceof CalcError ? e.message : `Unexpected error: ${String(e)}`;
    }
  }
</script>

<div class="calibration">
  <p>
    Enter the totals from one real invoice against a flat-rate plan to check the engine's arithmetic
    before trusting interval-based comparisons. Manual entry only supports flat-rate plans — a
    single bill total has no timestamps for a time-of-use split.
  </p>

  {#if flatPlans.length === 0}
    <p role="alert">Create a flat-rate plan on the Plans tab first.</p>
  {:else}
    <form onsubmit={submitForm}>
      <label>
        Plan
        <select bind:value={calibrationState.form.planId} required>
          {#each flatPlans as plan (plan.id)}
            <option value={plan.id}>{plan.name} ({plan.retailer})</option>
          {/each}
        </select>
      </label>

      <div class="period">
        <label>
          Period start
          <input type="date" bind:value={calibrationState.form.periodStart} required />
        </label>
        <label>
          Period end
          <input type="date" bind:value={calibrationState.form.periodEnd} required />
        </label>
      </div>

      <label>
        General usage (kWh)
        <input
          type="number"
          min="0"
          step="any"
          bind:value={calibrationState.form.generalKwh}
          required
        />
      </label>
      <label>
        Controlled Load (kWh)
        <input
          type="number"
          min="0"
          step="any"
          bind:value={calibrationState.form.controlledLoadKwh}
          placeholder="not applicable"
        />
      </label>
      <label>
        Number of controlled load circuits
        <input
          type="number"
          min="1"
          step="1"
          bind:value={calibrationState.form.controlledLoadCircuits}
          disabled={calibrationState.form.controlledLoadKwh === null}
          required
        />
      </label>
      <label>
        Solar feed-in (kWh)
        <input
          type="number"
          min="0"
          step="any"
          bind:value={calibrationState.form.feedInKwh}
          required
        />
      </label>
      <label>
        Actual bill total ($)
        <input
          type="number"
          min="0"
          step="0.01"
          bind:value={calibrationState.form.actualDollars}
          required
        />
      </label>

      <button type="submit">Check calibration</button>
    </form>

    {#if calibrationState.error}
      <p class="error" role="alert">{calibrationState.error}</p>
    {/if}

    {#if calibrationState.result}
      {@const result = calibrationState.result}
      <article class="result">
        <h3>Calculated vs actual</h3>
        <dl class="summary">
          <dt>Calculated total (best-case)</dt>
          <dd>{formatCents(result.bill.bestCaseTotalCents)}</dd>
          {#if result.bill.guaranteedTotalCents !== result.bill.bestCaseTotalCents}
            <dt>Calculated total (guaranteed)</dt>
            <dd>{formatCents(result.bill.guaranteedTotalCents)}</dd>
          {/if}
          <dt>Actual total</dt>
          <dd>{formatCents(result.actualCents)}</dd>
          <dt class="total-label">Difference (vs best-case)</dt>
          <dd class="total">{formatCents(result.differenceCents)}</dd>
          <dt>Variance</dt>
          <dd>{result.variancePct === null ? 'n/a' : `${result.variancePct.toFixed(2)}%`}</dd>
        </dl>
        {#if result.bill.guaranteedTotalCents !== result.bill.bestCaseTotalCents}
          <p class="note">
            This plan has a conditional discount. Difference and variance compare the actual total
            against the best case (every conditional discount met) — if you didn't meet one, compare
            against the guaranteed total above instead.
          </p>
        {/if}

        {#if result.differenceCents !== 0}
          <p class="note">
            The engine rounds only the final total (ADR-0004), while a printed invoice rounds per
            line item — a cent-level difference may be that rounding convention rather than a
            data-entry error.
          </p>
        {/if}

        <h4>Breakdown</h4>
        <dl>
          <dt>Supply</dt>
          <dd>{formatCents(result.bill.supplyCents)}</dd>
          <dt>General usage</dt>
          <dd>{formatCents(result.bill.generalUsageCents)}</dd>
          <dt>
            Controlled Load{#if result.bill.controlledLoadCircuits > 1}
              ({result.bill.controlledLoadCircuits} circuits){/if}
          </dt>
          <dd>
            {result.bill.controlledLoadApplicable
              ? formatCents(result.bill.controlledLoadCents)
              : 'not applicable'}
          </dd>
          {#if result.bill.controlledLoadPricing === 'regularTariff'}
            <dd class="note full-width">
              Priced on the regular tariff: this plan has no controlled load rate
            </dd>
          {/if}
          <dt>Solar credit</dt>
          <dd>{formatCents(-result.bill.solarCreditCents)}</dd>
        </dl>
      </article>
    {/if}
  {/if}
</div>

<style>
  .error {
    color: #b00020;
  }

  .note {
    color: #666;
    font-size: 0.875rem;
  }

  form {
    margin-top: 1rem;
    max-width: 32rem;
  }

  form label {
    display: block;
    margin-top: 0.5rem;
  }

  .period {
    display: flex;
    gap: 1.5rem;
  }

  .result {
    border: 1px solid #8886;
    border-radius: 4px;
    padding: 1rem;
    margin-top: 1.5rem;
    max-width: 24rem;
  }

  .result h4 {
    margin-bottom: 0;
  }

  dl {
    display: grid;
    grid-template-columns: 1fr auto;
    gap: 0.25rem 1rem;
    margin: 0.5rem 0 0;
  }

  dt {
    color: #666;
  }

  dd {
    margin: 0;
    text-align: right;
  }

  dd.full-width {
    grid-column: 1 / -1;
    text-align: left;
  }

  .total-label {
    font-weight: bold;
    color: inherit;
  }

  .total {
    font-weight: bold;
  }
</style>
