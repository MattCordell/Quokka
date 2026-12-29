<script lang="ts">
  import { loadPlans, savePlans } from '../lib/storage/persistence';
  import {
    DISCOUNT_COMPONENTS,
    TOU_DAYS,
    type Discount,
    type Plan,
    type TouBand,
  } from '../lib/plan/types';
  import { analyzeCoverage, formatTime, parseTime } from '../lib/plan/coverage';
  import {
    applyPlanImport,
    copyPlan,
    exportPlans,
    parsePlanImport,
    planExportFilename,
    type ImportChoice,
    type PlanImportIssueType,
    type PlanImportResult,
  } from '../lib/plan/transfer';
  import { downloadTextFile } from '../lib/download';
  import {
    importPlanFromEme,
    type BrandPathSource,
    type EmeImportResult,
    type EmeRefusal,
  } from '../lib/cdr';
  import CoverageStrip from '../components/CoverageStrip.svelte';
  import ImportReviewPanel from '../components/ImportReviewPanel.svelte';
  import RetailerPicker from '../components/RetailerPicker.svelte';
  import PlanPicker from '../components/PlanPicker.svelte';

  interface FormState {
    type: 'flat_rate' | 'time_of_use';
    name: string;
    retailer: string;
    generalCentsPerDay: number;
    controlledLoadCentsPerDay: number;
    generalRateCentsPerKwh: number;
    touBands: TouBand[];
    controlledLoadRateCentsPerKwh: number;
    feedInRateCentsPerKwh: number;
    discounts: Discount[];
  }

  // 30-min grid (ADR-0001): "starts" options are inclusive marks 00:00-23:30; "ends" options
  // are the exclusive marks 00:30-24:00 the half-open band boundary is actually stored as.
  const START_TIME_OPTIONS = Array.from({ length: 48 }, (_, i) => formatTime(i * 30));
  const END_TIME_OPTIONS = Array.from({ length: 48 }, (_, i) => formatTime((i + 1) * 30));

  function defaultBand(): TouBand {
    return {
      label: 'All week',
      startTime: '00:00',
      endTime: '24:00',
      rateCentsPerKwh: 0,
      days: [...TOU_DAYS],
    };
  }

  // 'conditional' is the conservative default direction: mis-recording a conditional discount as
  // guaranteed understates the guaranteed total (promises a price the user might not get), while
  // the reverse merely overstates guaranteed while best-case stays correct (ADR-0007).
  function defaultDiscount(): Discount {
    return {
      id: crypto.randomUUID(),
      label: '',
      kind: 'conditional',
      percent: 0,
      components: [...DISCOUNT_COMPONENTS],
    };
  }

  function emptyForm(): FormState {
    return {
      type: 'flat_rate',
      name: '',
      retailer: '',
      generalCentsPerDay: 0,
      controlledLoadCentsPerDay: 0,
      generalRateCentsPerKwh: 0,
      touBands: [defaultBand()],
      controlledLoadRateCentsPerKwh: 0,
      feedInRateCentsPerKwh: 0,
      discounts: [],
    };
  }

  let plans = $state<Plan[]>(loadPlans());
  let saveWarning = $state<string | null>(null);
  let confirmingDeleteId = $state<string | null>(null);
  let editingId = $state<string | null>(null);
  let form = $state<FormState>(emptyForm());

  let importResult = $state<PlanImportResult | null>(null);
  let importChoices = $state<Record<number, ImportChoice>>({});
  let importMode = $state<'merge' | 'replace'>('merge');
  let importError = $state<string | null>(null);
  let confirmingReplace = $state(false);

  // Energy Made Easy import (ADR-0018). The imported plan only fills the form below; nothing is
  // written to storage until the user submits it.
  let emeInput = $state('');
  let emeBusy = $state(false);
  let emeError = $state<string | null>(null);
  type EmeImport = Extract<EmeImportResult, { ok: true }>;
  // The import that filled the form, and a plan that was refused and so did not touch it.
  let emeReview = $state<EmeImport | null>(null);
  let emeRefusal = $state<EmeRefusal | null>(null);
  // An import that arrived while the form held unsaved work; applied only if the user agrees.
  let emePending = $state<EmeImport | null>(null);
  // The submitted link whose retailer was not recognised; the picker is open while it is set.
  let emePickerLink = $state<string | null>(null);

  // Only meaningful while form.type === 'time_of_use'; null otherwise.
  let coverage = $derived(form.type === 'time_of_use' ? analyzeCoverage(form.touBands, 30) : null);

  // A discount with no component selected would price as a silent 0% — `required` can't express
  // "at least one of this checkbox group", so it's checked here instead.
  let discountErrors = $derived(form.discounts.map((d) => d.components.length === 0));
  let discountPercentSum = $derived(form.discounts.reduce((sum, d) => sum + d.percent, 0));

  // Announced instead of the panel itself, so a screen reader does not read out every flag.
  let emeAnnouncement = $derived(
    emeRefusal
      ? `Could not import ${planLabel(emeRefusal.planName)}. The reasons are listed below.`
      : emeReview
        ? `Imported ${planLabel(emeReview.plan.name)}. Check the review panel before saving.`
        : '',
  );

  function planLabel(name: string): string {
    return name ? `"${name}"` : 'the plan';
  }

  let formValid = $derived(
    (form.type !== 'time_of_use' || !!coverage?.ok) && !discountErrors.some((e) => e),
  );

  function startCreate() {
    editingId = null;
    form = emptyForm();
    clearEmeState();
  }

  function startEdit(plan: Plan) {
    editingId = plan.id;
    form = planToForm(plan);
    clearEmeState();
  }

  function clearEmeState() {
    emeError = null;
    emeReview = null;
    emeRefusal = null;
    emePending = null;
    emePickerLink = null;
  }

  // True when the form still equals a fresh one, so replacing it loses nothing.
  function formIsPristine(): boolean {
    return editingId === null && JSON.stringify(form) === JSON.stringify(emptyForm());
  }

  function planToForm(plan: Plan): FormState {
    return {
      type: plan.type,
      name: plan.name,
      retailer: plan.retailer,
      generalCentsPerDay: plan.supply.generalCentsPerDay,
      controlledLoadCentsPerDay: plan.supply.controlledLoadCentsPerDay,
      generalRateCentsPerKwh: plan.type === 'flat_rate' ? plan.usage.generalRateCentsPerKwh : 0,
      touBands:
        plan.type === 'time_of_use'
          ? plan.touBands.map((b) => ({ ...b, days: [...b.days] }))
          : [defaultBand()],
      controlledLoadRateCentsPerKwh: plan.controlledLoad.rateCentsPerKwh,
      feedInRateCentsPerKwh: plan.feedInRateCentsPerKwh,
      // components is a nested array — a shallow spread would alias the persisted plan and let
      // an abandoned edit mutate loaded state.
      discounts: plan.discounts.map((d) => ({ ...d, components: [...d.components] })),
    };
  }

  async function importFromEme(event: SubmitEvent) {
    event.preventDefault();
    if (emeBusy) return;
    emePickerLink = null;
    await runEmeImport(emeInput);
  }

  // Retries the link that failed, even if the text box has changed since.
  async function retryWithRetailer(brandPath: string) {
    if (emeBusy || emePickerLink === null) return;
    await runEmeImport(emePickerLink, brandPath);
  }

  async function importFromList(planId: string, brandPath: string) {
    if (emeBusy) return;
    emePickerLink = null;
    await runEmeImport(planId, brandPath, 'plan-list');
  }

  async function runEmeImport(link: string, brandPath?: string, source?: BrandPathSource) {
    emeBusy = true;
    emeError = null;
    emeRefusal = null;
    try {
      const result = await importPlanFromEme(link, undefined, brandPath, source);
      if (!result.ok) {
        if (result.kind === 'unsupported') {
          emeRefusal = result;
          emePickerLink = null;
          // An older plan still waiting to replace the form would contradict the refusal.
          emePending = null;
          return;
        }
        emeError = result.message;
        if (result.kind === 'unknown-retailer') emePickerLink = link;
        return;
      }
      emePickerLink = null;
      // The panel for the plan in the form stays until this one replaces it.
      emePending = null;
      // Keep anything else the user has typed in the box since. A list import never came from it.
      if (source !== 'plan-list' && emeInput === link) emeInput = '';
      // Checked after the request finishes, so edits made while it was in flight count too.
      if (formIsPristine()) applyEmeImport(result);
      else emePending = result;
    } finally {
      emeBusy = false;
    }
  }

  function applyEmeImport(imported: EmeImport) {
    // editingId stays null so Save creates a new plan with a fresh id (see submitForm).
    editingId = null;
    form = planToForm(imported.plan);
    emePending = null;
    emeReview = imported;
  }

  function addBand() {
    form.touBands = [...form.touBands, defaultBand()];
  }

  function removeBand(index: number) {
    form.touBands = form.touBands.filter((_, i) => i !== index);
  }

  function addDiscount() {
    form.discounts = [...form.discounts, defaultDiscount()];
  }

  function removeDiscount(index: number) {
    form.discounts = form.discounts.filter((_, i) => i !== index);
  }

  function persist(next: Plan[]) {
    plans = next;
    const result = savePlans(next);
    saveWarning = result.ok ? null : result.message;
  }

  function submitForm(event: SubmitEvent) {
    event.preventDefault();
    if (!formValid) return;

    const base = {
      id: editingId ?? crypto.randomUUID(),
      name: form.name.trim(),
      retailer: form.retailer.trim(),
      supply: {
        generalCentsPerDay: form.generalCentsPerDay,
        controlledLoadCentsPerDay: form.controlledLoadCentsPerDay,
      },
      controlledLoad: {
        rateCentsPerKwh: form.controlledLoadRateCentsPerKwh,
      },
      feedInRateCentsPerKwh: form.feedInRateCentsPerKwh,
      discounts: form.discounts.map((d) => ({ ...d, components: [...d.components] })),
    };

    const plan: Plan =
      form.type === 'flat_rate'
        ? {
            ...base,
            type: 'flat_rate',
            usage: { generalRateCentsPerKwh: form.generalRateCentsPerKwh },
          }
        : { ...base, type: 'time_of_use', touBands: form.touBands };

    const next = editingId ? plans.map((p) => (p.id === editingId ? plan : p)) : [...plans, plan];

    persist(next);
    startCreate();
  }

  function describeDiscounts(plan: Plan): string {
    if (plan.discounts.length === 0) return 'None';
    return plan.discounts
      .map(
        (d) =>
          `${d.label || (d.kind === 'guaranteed' ? 'Guaranteed' : 'Conditional')} ${d.percent}%`,
      )
      .join(', ');
  }

  function deletePlan(id: string) {
    persist(plans.filter((p) => p.id !== id));
    confirmingDeleteId = null;
    if (editingId === id) startCreate();
  }

  function duplicatePlan(plan: Plan) {
    persist([...plans, copyPlan(plan, { name: `${plan.name} (copy)` })]);
  }

  function exportAll() {
    downloadTextFile(planExportFilename(plans), exportPlans(plans));
  }

  function exportOne(plan: Plan) {
    downloadTextFile(planExportFilename([plan]), exportPlans([plan]));
  }

  // Changes made to a plan that can still be imported; anything else is a reason it cannot.
  function isNoteIssue(type: PlanImportIssueType): boolean {
    return type !== 'plan-shape' && type !== 'band-coverage';
  }

  function cancelImport() {
    importResult = null;
    importChoices = {};
    confirmingReplace = false;
  }

  async function onImportFileChange(event: Event) {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = ''; // allow re-selecting the same file to retry after an error
    if (!file) return;

    importError = null;
    importMode = 'merge';
    cancelImport();

    let text: string;
    try {
      text = await file.text();
    } catch (e) {
      importError = `Could not read the file: ${e instanceof Error ? e.message : String(e)}`;
      return;
    }

    const result = parsePlanImport(text, plans);
    if (result.candidates.length === 0) {
      importError = result.issues[0]?.message ?? 'Import failed.';
      return;
    }

    importResult = result;
    const defaults: Record<number, ImportChoice> = {};
    for (const candidate of result.candidates) {
      if (candidate.collision) defaults[candidate.sourceIndex] = 'keep-both';
    }
    importChoices = defaults;
  }

  function confirmMergeImport() {
    if (!importResult) return;
    persist(applyPlanImport(plans, importResult.candidates, importChoices, 'merge'));
    cancelImport();
  }

  function confirmReplaceImport() {
    if (!importResult) return;
    persist(applyPlanImport(plans, importResult.candidates, importChoices, 'replace'));
    cancelImport();
  }
</script>

<section>
  <h2>Plans</h2>
  <p>All rates are GST-inclusive.</p>

  {#if saveWarning}
    <p class="error" role="alert">Could not save plans on this device: {saveWarning}</p>
  {/if}

  <section class="transfer">
    <h3>Import / export</h3>
    <button type="button" onclick={exportAll} disabled={plans.length === 0}>
      Export all plans
    </button>
    <label>
      Import plans from a JSON file
      <input type="file" accept=".json,application/json" onchange={onImportFileChange} />
    </label>

    {#if importError}
      <p class="error" role="alert">{importError}</p>
    {/if}

    {#if importResult}
      <div class="import-review">
        <fieldset>
          <legend>Import mode</legend>
          <label class="inline">
            <input type="radio" name="importMode" value="merge" bind:group={importMode} />
            Merge into library
          </label>
          <label class="inline">
            <input type="radio" name="importMode" value="replace" bind:group={importMode} />
            Replace whole library
          </label>
        </fieldset>

        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Retailer</th>
              <th>Type</th>
              <th>Status</th>
              <th><span class="sr-only">Choice</span></th>
            </tr>
          </thead>
          <tbody>
            {#each importResult.candidates as candidate (candidate.sourceIndex)}
              <tr>
                <td>{candidate.plan.name || '(unnamed)'}</td>
                <td>{candidate.plan.retailer || '(unknown)'}</td>
                <td>{candidate.plan.type === 'flat_rate' ? 'Flat rate' : 'Time of use'}</td>
                <td>
                  {#if !candidate.importable}
                    {#each candidate.issues.filter((i) => i.type === 'plan-shape' || i.type === 'band-coverage') as issue, i (i)}
                      <p class="error" role="alert">{issue.message}</p>
                    {/each}
                    {#each candidate.issues.filter((i) => isNoteIssue(i.type)) as issue, i (i)}
                      <p class="note">{issue.message}</p>
                    {/each}
                  {:else}
                    {#if candidate.collision}
                      <p class="note">
                        Collides (by {candidate.collision.kind}) with "{candidate.collision
                          .existingLabel}".
                      </p>
                    {/if}
                    {#each candidate.issues.filter((i) => isNoteIssue(i.type)) as issue, i (i)}
                      <p class="note">{issue.message}</p>
                    {/each}
                  {/if}
                </td>
                <td>
                  {#if candidate.importable && candidate.collision && importMode === 'merge'}
                    <fieldset class="choice">
                      <legend class="sr-only">Choice for {candidate.plan.name}</legend>
                      <label class="inline">
                        <input
                          type="radio"
                          name="importChoice{candidate.sourceIndex}"
                          value="skip"
                          bind:group={importChoices[candidate.sourceIndex]}
                        />
                        Skip
                      </label>
                      <label class="inline">
                        <input
                          type="radio"
                          name="importChoice{candidate.sourceIndex}"
                          value="keep-both"
                          bind:group={importChoices[candidate.sourceIndex]}
                        />
                        Keep both
                      </label>
                      <label class="inline">
                        <input
                          type="radio"
                          name="importChoice{candidate.sourceIndex}"
                          value="overwrite"
                          bind:group={importChoices[candidate.sourceIndex]}
                        />
                        Overwrite
                      </label>
                    </fieldset>
                  {/if}
                </td>
              </tr>
            {/each}
          </tbody>
        </table>

        {#if importMode === 'merge'}
          <button
            type="button"
            onclick={confirmMergeImport}
            disabled={!importResult.candidates.some((c) => c.importable)}
          >
            Import
          </button>
        {:else if confirmingReplace}
          <p class="note">
            {importResult.candidates.filter((c) => c.importable).length} imported plans will replace your
            {plans.length} saved plans.
          </p>
          <button type="button" onclick={confirmReplaceImport}>Confirm replace</button>
          <button type="button" onclick={() => (confirmingReplace = false)}>Cancel</button>
        {:else}
          <button
            type="button"
            onclick={() => (confirmingReplace = true)}
            disabled={!importResult.candidates.some((c) => c.importable)}
          >
            Replace whole library
          </button>
        {/if}

        <button type="button" onclick={cancelImport}>Cancel import</button>
      </div>
    {/if}
  </section>

  <section class="eme-import">
    <h3>Import from Energy Made Easy</h3>
    <form onsubmit={importFromEme}>
      <label>
        Energy Made Easy plan link or plan ID
        <input
          type="text"
          bind:value={emeInput}
          placeholder="https://www.energymadeeasy.gov.au/plan?id=..."
          required
        />
      </label>
      <button type="submit" disabled={emeBusy}>
        {emeBusy ? 'Importing…' : 'Import plan'}
      </button>
    </form>
    <p class="note">
      Single-rate and time-of-use plans with the same rates all year. The plan opens in the form
      below for you to review. Nothing is saved until you create the plan.
    </p>

    <PlanPicker busy={emeBusy} onchoose={importFromList} />

    <div aria-live="polite">
      {#if emeError}
        <p class="error" role="alert">{emeError}</p>
      {/if}
      {#if emePending}
        <div class="eme-review" role="alert">
          <p>
            Replacing the form below loses any unsaved changes. Use the imported plan "{emePending
              .plan.name}" instead?
          </p>
          <button type="button" onclick={() => applyEmeImport(emePending!)}>
            Replace the form
          </button>
          <button type="button" onclick={() => (emePending = null)}>Keep my changes</button>
        </div>
      {/if}
      <p class="sr-only">{emeAnnouncement}</p>
    </div>

    <!-- Outside the live region too: the announcement above points to these. -->
    {#if emeRefusal}
      <ImportReviewPanel
        heading={`Could not import ${planLabel(emeRefusal.planName)}`}
        summary={emeReview
          ? `The form below is unchanged: it still holds ${planLabel(emeReview.plan.name)}, imported earlier. Discard that plan first if you want to enter this one manually.`
          : 'The form below is unchanged. You can still enter the plan manually.'}
        planLabel={planLabel(emeRefusal.planName)}
        planUrl={emeRefusal.emeUrl}
        reasons={emeRefusal.reasons}
        flags={emeRefusal.notImported}
      />
    {/if}
    {#if emeReview}
      <ImportReviewPanel
        heading={`Imported ${planLabel(emeReview.plan.name)}`}
        summary="The plan is in the form below. Rates are GST-inclusive. Review it, then choose Create plan to save it."
        planLabel={planLabel(emeReview.plan.name)}
        planUrl={emeReview.emeUrl}
        notes={emeReview.notes}
        adjustments={emeReview.adjustments}
        flags={emeReview.notImported}
      >
        {#if coverage && !coverage.ok}
          <p role="alert">
            The time bands have problems, listed under the bands below. Fix them before you can
            create the plan.
          </p>
        {/if}
        {#snippet actions()}
          <button type="button" onclick={startCreate}>Discard imported plan</button>
        {/snippet}
      </ImportReviewPanel>
    {/if}

    <!-- Outside the live region, so a screen reader does not read out every retailer. -->
    {#if emePickerLink !== null}
      {#key emePickerLink}
        <RetailerPicker busy={emeBusy} onchoose={retryWithRetailer} />
      {/key}
    {/if}
  </section>

  <form onsubmit={submitForm}>
    <h3>
      {editingId ? 'Edit plan' : form.type === 'flat_rate' ? 'New flat-rate plan' : 'New TOU plan'}
    </h3>

    <label>
      Plan name
      <input type="text" bind:value={form.name} required />
    </label>

    <label>
      Retailer
      <input type="text" bind:value={form.retailer} required />
    </label>

    <fieldset>
      <legend>Plan type</legend>
      <label class="inline">
        <input type="radio" name="planType" value="flat_rate" bind:group={form.type} />
        Flat rate
      </label>
      <label class="inline">
        <input type="radio" name="planType" value="time_of_use" bind:group={form.type} />
        Time of use
      </label>
    </fieldset>

    <fieldset>
      <legend>Supply charges (c/day)</legend>
      <label>
        General
        <input type="number" min="0" step="any" bind:value={form.generalCentsPerDay} required />
      </label>
      <label>
        Controlled Load
        <input
          type="number"
          min="0"
          step="any"
          bind:value={form.controlledLoadCentsPerDay}
          required
        />
      </label>
    </fieldset>

    <fieldset>
      <legend>Usage rates (c/kWh)</legend>
      {#if form.type === 'flat_rate'}
        <label>
          General
          <input
            type="number"
            min="0"
            step="any"
            bind:value={form.generalRateCentsPerKwh}
            required
          />
        </label>
      {/if}
      <label>
        Controlled Load
        <input
          type="number"
          min="0"
          step="any"
          bind:value={form.controlledLoadRateCentsPerKwh}
          required
        />
      </label>
      <label>
        Feed-in (solar credit)
        <input type="number" min="0" step="any" bind:value={form.feedInRateCentsPerKwh} required />
      </label>
    </fieldset>

    <fieldset>
      <legend>Discounts</legend>

      {#each form.discounts as discount, i (discount.id)}
        <fieldset class="discount">
          <legend>Discount {i + 1}</legend>
          <label>
            Label
            <input type="text" bind:value={discount.label} placeholder="e.g. Pay on time" />
          </label>
          <fieldset class="kind">
            <legend>Kind</legend>
            <label class="inline">
              <input
                type="radio"
                name="discountKind{i}"
                value="guaranteed"
                bind:group={discount.kind}
              />
              Guaranteed
            </label>
            <label class="inline">
              <input
                type="radio"
                name="discountKind{i}"
                value="conditional"
                bind:group={discount.kind}
              />
              Conditional
            </label>
          </fieldset>
          <label>
            Percent (%)
            <input
              type="number"
              min="0"
              max="100"
              step="any"
              bind:value={discount.percent}
              required
            />
          </label>
          <fieldset class="components">
            <legend>Applies to</legend>
            {#each DISCOUNT_COMPONENTS as component (component)}
              <label class="inline">
                <input type="checkbox" bind:group={discount.components} value={component} />
                {component === 'usage' ? 'Usage' : 'Supply charge'}
              </label>
            {/each}
          </fieldset>
          {#if discountErrors[i]}
            <p class="error" role="alert">
              Select at least one component this discount applies to.
            </p>
          {/if}
          <button type="button" onclick={() => removeDiscount(i)}>Remove discount</button>
        </fieldset>
      {/each}

      <button type="button" onclick={addDiscount}>Add discount</button>

      {#if discountPercentSum > 100}
        <p class="note">
          These discount percentages sum to over 100% — double-check this is intentional.
        </p>
      {/if}

      <p class="note">
        A guaranteed discount always applies; a conditional discount (e.g. pay-on-time) only applies
        to the best-case total (ADR-0007).
      </p>
    </fieldset>

    {#if form.type === 'time_of_use'}
      <fieldset>
        <legend>TOU bands (General usage)</legend>

        {#each form.touBands as band, i (i)}
          <fieldset class="band">
            <legend>Band {i + 1}</legend>
            <label>
              Label
              <input type="text" bind:value={band.label} required />
            </label>
            <label>
              Starts
              <select bind:value={band.startTime}>
                {#each START_TIME_OPTIONS as t (t)}
                  <option value={t}>{t}</option>
                {/each}
              </select>
            </label>
            <label>
              Ends
              <select bind:value={band.endTime}>
                {#each END_TIME_OPTIONS as t (t)}
                  <option value={t}>{t}</option>
                {/each}
              </select>
            </label>
            <p class="note">
              Covers up to {formatTime(parseTime(band.endTime) - 1)}
            </p>
            <label>
              Rate (c/kWh)
              <input type="number" min="0" step="any" bind:value={band.rateCentsPerKwh} required />
            </label>
            <fieldset class="days">
              <legend>Days</legend>
              {#each TOU_DAYS as day (day)}
                <label class="inline">
                  <input type="checkbox" bind:group={band.days} value={day} />
                  {day}
                </label>
              {/each}
            </fieldset>
            <button type="button" onclick={() => removeBand(i)}>Remove band</button>
          </fieldset>
        {/each}

        <button type="button" onclick={addBand}>Add band</button>

        <div class="coverage">
          <CoverageStrip grid={coverage?.grid ?? []} />
          {#if coverage && !coverage.ok}
            <div class="coverage-errors" role="alert">
              <p>Cannot save — Band Coverage is invalid:</p>
              {#each coverage.misaligned as label, i (i)}
                <p>Misaligned boundary: {label}</p>
              {/each}
              {#each coverage.gaps as g, i (i)}
                <p>Gap: {g.day} {g.range}</p>
              {/each}
              {#each coverage.overlaps as o, i (i)}
                <p>Overlap: {o.day} {o.range}</p>
              {/each}
            </div>
          {/if}
        </div>
      </fieldset>
    {/if}

    <p class="note">
      The controlled load rate and supply charge only apply to a household with a register mapped to
      Controlled Load — otherwise it shows as "not applicable" on a bill, regardless of what's
      entered here. The supply charge is billed once for each controlled load circuit.
    </p>
    <p class="note">
      A controlled load rate of 0 means the plan does not offer controlled load. That usage is then
      priced on the regular tariff, and no controlled load supply charge applies.
    </p>

    <button type="submit" disabled={!formValid}>
      {editingId ? 'Save changes' : 'Create plan'}
    </button>
    {#if editingId}
      <button type="button" onclick={startCreate}>Cancel edit</button>
    {/if}
  </form>

  {#if plans.length > 0}
    <table>
      <thead>
        <tr>
          <th>Name</th>
          <th>Retailer</th>
          <th>Type</th>
          <th>Discounts</th>
          <th><span class="sr-only">Edit</span></th>
          <th><span class="sr-only">Duplicate</span></th>
          <th><span class="sr-only">Export</span></th>
          <th><span class="sr-only">Delete</span></th>
        </tr>
      </thead>
      <tbody>
        {#each plans as p (p.id)}
          <tr>
            <td>{p.name}</td>
            <td>{p.retailer}</td>
            <td>{p.type === 'flat_rate' ? 'Flat rate' : 'Time of use'}</td>
            <td>{describeDiscounts(p)}</td>
            <td>
              <button type="button" onclick={() => startEdit(p)}>Edit</button>
            </td>
            <td>
              <button type="button" onclick={() => duplicatePlan(p)}>Duplicate</button>
            </td>
            <td>
              <button type="button" onclick={() => exportOne(p)}>Export</button>
            </td>
            <td>
              {#if confirmingDeleteId === p.id}
                <button type="button" onclick={() => deletePlan(p.id)}>Confirm delete</button>
                <button type="button" onclick={() => (confirmingDeleteId = null)}>Cancel</button>
              {:else}
                <button type="button" onclick={() => (confirmingDeleteId = p.id)}>Delete</button>
              {/if}
            </td>
          </tr>
        {/each}
      </tbody>
    </table>
  {:else}
    <p>No plans saved yet — create one above.</p>
  {/if}
</section>

<style>
  .error {
    color: #b00020;
  }

  .note {
    color: #666;
    font-size: 0.875rem;
  }

  .transfer {
    margin-top: 1rem;
  }

  .import-review {
    margin-top: 1rem;
  }

  .eme-import {
    margin-top: 1rem;
  }

  .eme-review {
    margin-top: 0.75rem;
    max-width: 32rem;
  }

  .import-review table {
    margin-top: 0.75rem;
  }

  fieldset.choice {
    border: none;
    padding: 0;
  }

  form {
    margin-top: 1rem;
    max-width: 32rem;
  }

  form label {
    display: block;
    margin-top: 0.5rem;
  }

  form label.inline {
    display: inline-block;
    margin-right: 1rem;
  }

  fieldset {
    margin-top: 1rem;
  }

  fieldset.band {
    border: 1px solid #8886;
    margin-top: 0.75rem;
  }

  fieldset.discount {
    border: 1px solid #8886;
    margin-top: 0.75rem;
  }

  fieldset.days,
  fieldset.kind,
  fieldset.components {
    border: none;
    padding: 0;
  }

  .coverage {
    margin-top: 0.75rem;
  }

  .coverage-errors {
    color: #b00020;
  }

  table {
    border-collapse: collapse;
    margin-top: 1.5rem;
    width: 100%;
  }

  th,
  td {
    border: 1px solid #8886;
    padding: 0.375rem 0.75rem;
    text-align: left;
  }

  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    padding: 0;
    margin: -1px;
    overflow: hidden;
    clip: rect(0, 0, 0, 0);
    white-space: nowrap;
    border: 0;
  }
</style>
