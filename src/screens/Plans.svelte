<script lang="ts">
  import { tick } from 'svelte';
  import { loadPlans, savePlans } from '../lib/storage/persistence';
  import { isSameValue } from '../lib/equal';
  import {
    DISCOUNT_COMPONENTS,
    TOU_DAYS,
    type Discount,
    type Plan,
    type TouBand,
  } from '../lib/plan/types';
  import { analyzeCoverage, formatTime, parseTime } from '../lib/plan/coverage';
  import {
    applyPlanImportWithOutcome,
    copyPlan,
    describePlanImport,
    exportPlans,
    parsePlanImport,
    planExportFilename,
    previewImportedPlan,
    type ImportChoice,
    type ImportMode,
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
  let importMode = $state<ImportMode>('merge');
  let importError = $state<string | null>(null);
  let confirmingReplace = $state(false);
  // What the last JSON import did. It describes the library, so any later change to it clears it.
  let importMessage = $state<string | null>(null);

  // The saved plan open in the form, and what the chosen import would save in its place.
  let editedPlan = $derived(plans.find((p) => p.id === editingId));
  let editAfterImport = $derived(
    importResult && editedPlan
      ? previewImportedPlan(
          plans,
          importResult.candidates,
          importChoices,
          importMode,
          editedPlan.id,
        )
      : undefined,
  );
  // Only a replace can remove it (#111). A replace or an overwrite can change it (#114).
  let editRemovedByImport = $derived(importResult && !editAfterImport ? editedPlan : undefined);
  let importChangesEdit = $derived(!!editAfterImport && !isSameValue(editAfterImport, editedPlan));
  // Set only when there is something in the form to lose, so it drives the warning.
  let unsavedEditChangedByImport = $derived(
    importChangesEdit && editedPlan && !isSameValue(form, planToForm(editedPlan))
      ? editedPlan
      : undefined,
  );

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

  async function startEdit(plan: Plan) {
    editingId = plan.id;
    form = planToForm(plan);
    clearEmeState();
    await reveal(FORM_HEADING_ID);
  }

  async function cancelEdit() {
    const id = editingId;
    startCreate();
    if (id !== null) await reveal(savedPlanHeadingId(id));
  }

  const FORM_HEADING_ID = 'plan-form-heading';
  const SAVE_WARNING_ID = 'plan-save-warning';
  const IMPORT_RESULT_ID = 'plan-import-result';

  function savedPlanHeadingId(planId: string): string {
    return `saved-plan-${planId}`;
  }

  // The saved plans and the form can be more than a screen apart, so an action in one that shows
  // its result in the other takes the user there. Focus moves too, for keyboard and screen reader.
  async function reveal(targetId: string) {
    await tick();
    const target = document.getElementById(targetId);
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'start' });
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
    importMessage = null;
    plans = next;
    const result = savePlans(next);
    saveWarning = result.ok ? null : result.message;
  }

  async function submitForm(event: SubmitEvent) {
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
    // A failed save must not look like a saved plan, so show the warning instead.
    await reveal(saveWarning ? SAVE_WARNING_ID : savedPlanHeadingId(plan.id));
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
    importMessage = null;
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

  // Saves the chosen plans and closes the panel. Follow it with revealImport().
  function applyImport(mode: ImportMode) {
    if (!importResult) return;
    const { plans: next, outcome } = applyPlanImportWithOutcome(
      plans,
      importResult.candidates,
      importChoices,
      mode,
    );
    persist(next);
    cancelImport();
    // A failed save must not look like a successful import, so only the warning shows.
    if (!saveWarning) importMessage = describePlanImport(outcome);
  }

  async function revealImport() {
    await reveal(saveWarning ? SAVE_WARNING_ID : IMPORT_RESULT_ID);
  }

  // Imports, then brings the edit form into line with the library.
  async function confirmImport() {
    // Read first: both are derived from the library and import state that change below.
    const removesEdit = editRemovedByImport !== undefined;
    const changesEdit = importChangesEdit;
    applyImport(importMode);
    // Set the form directly. startCreate() and startEdit() would drop an Energy Made Easy plan
    // still waiting for the form, and startEdit() would take focus from the import message.
    if (removesEdit) {
      editingId = null;
      form = emptyForm();
    } else if (changesEdit && editedPlan) {
      form = planToForm(editedPlan);
    }
    await revealImport();
  }
</script>

<section class="stack loose">
  <div>
    <h2>Plans</h2>
    <p class="note">All rates are GST-inclusive.</p>
  </div>

  {#if saveWarning}
    <p id={SAVE_WARNING_ID} class="error reveal-target" role="alert" tabindex="-1">
      Could not save plans on this device: {saveWarning}
    </p>
  {/if}

  <section class="card stack">
    <h3>Saved plans</h3>
    {#if importMessage}
      <!-- No live-region role: it takes focus, and a role could announce it twice. -->
      <p id={IMPORT_RESULT_ID} class="import-result reveal-target" tabindex="-1">
        {importMessage}
      </p>
    {/if}
    {#if plans.length > 0}
      <ul class="plan-list">
        {#each plans as p (p.id)}
          <li class="plan">
            <div class="plan-details">
              <h4 id={savedPlanHeadingId(p.id)} class="reveal-target" tabindex="-1">{p.name}</h4>
              <p>{p.retailer}</p>
              <p class="note">
                {p.type === 'flat_rate' ? 'Flat rate' : 'Time of use'} · Discounts: {describeDiscounts(
                  p,
                )}
              </p>
            </div>
            <!-- Each name starts with the button's own text, so speech input still matches it. -->
            <div class="actions">
              <button type="button" aria-label="Edit {p.name}" onclick={() => startEdit(p)}>
                Edit
              </button>
              <button
                type="button"
                aria-label="Duplicate {p.name}"
                onclick={() => duplicatePlan(p)}
              >
                Duplicate
              </button>
              <button type="button" aria-label="Export {p.name}" onclick={() => exportOne(p)}>
                Export
              </button>
              {#if confirmingDeleteId === p.id}
                <button
                  type="button"
                  class="danger solid"
                  aria-label="Confirm delete of {p.name}"
                  onclick={() => deletePlan(p.id)}
                >
                  Confirm delete
                </button>
                <button
                  type="button"
                  aria-label="Cancel delete of {p.name}"
                  onclick={() => (confirmingDeleteId = null)}
                >
                  Cancel
                </button>
              {:else}
                <button
                  type="button"
                  class="danger"
                  aria-label="Delete {p.name}"
                  onclick={() => (confirmingDeleteId = p.id)}
                >
                  Delete
                </button>
              {/if}
            </div>
          </li>
        {/each}
      </ul>
    {:else}
      <p>
        No plans saved yet. Import one from Energy Made Easy, or enter the rates from a plan or bill
        in the form below.
      </p>
    {/if}
  </section>

  <section class="card stack">
    <h3>Import from Energy Made Easy</h3>
    <form class="stack" onsubmit={importFromEme}>
      <label class="field">
        Energy Made Easy plan link or plan ID
        <input
          type="text"
          bind:value={emeInput}
          placeholder="https://www.energymadeeasy.gov.au/plan?id=..."
          required
        />
      </label>
      <div class="actions">
        <button type="submit" class="primary" disabled={emeBusy}>
          {emeBusy ? 'Importing…' : 'Import plan'}
        </button>
      </div>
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
        <div class="banner stack" role="alert">
          <p>
            Replacing the form below loses any unsaved changes. Use the imported plan "{emePending
              .plan.name}" instead?
          </p>
          <div class="actions">
            <button type="button" class="danger" onclick={() => applyEmeImport(emePending!)}>
              Replace the form
            </button>
            <button type="button" onclick={() => (emePending = null)}>Keep my changes</button>
          </div>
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
          <p class="error" role="alert">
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

  <form class="card stack plan-form" onsubmit={submitForm}>
    <h3 id={FORM_HEADING_ID} class="reveal-target" tabindex="-1">
      {editingId ? 'Edit plan' : form.type === 'flat_rate' ? 'New flat-rate plan' : 'New TOU plan'}
    </h3>

    <label class="field">
      Plan name
      <input type="text" bind:value={form.name} required />
    </label>

    <label class="field">
      Retailer
      <input type="text" bind:value={form.retailer} required />
    </label>

    <fieldset>
      <legend>Plan type</legend>
      <div class="options">
        <label class="option">
          <input type="radio" name="planType" value="flat_rate" bind:group={form.type} />
          Flat rate
        </label>
        <label class="option">
          <input type="radio" name="planType" value="time_of_use" bind:group={form.type} />
          Time of use
        </label>
      </div>
    </fieldset>

    <fieldset>
      <legend>Supply charges (c/day)</legend>
      <div class="field-row">
        <label class="field">
          General
          <input type="number" min="0" step="any" bind:value={form.generalCentsPerDay} required />
        </label>
        <label class="field">
          Controlled Load
          <input
            type="number"
            min="0"
            step="any"
            bind:value={form.controlledLoadCentsPerDay}
            required
          />
        </label>
      </div>
    </fieldset>

    <fieldset>
      <legend>Usage rates (c/kWh)</legend>
      <div class="field-row">
        {#if form.type === 'flat_rate'}
          <label class="field">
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
        <label class="field">
          Controlled Load
          <input
            type="number"
            min="0"
            step="any"
            bind:value={form.controlledLoadRateCentsPerKwh}
            required
          />
        </label>
        <label class="field">
          Feed-in (solar credit)
          <input
            type="number"
            min="0"
            step="any"
            bind:value={form.feedInRateCentsPerKwh}
            required
          />
        </label>
      </div>
    </fieldset>

    <fieldset>
      <legend>Discounts</legend>
      <div class="stack">
        {#each form.discounts as discount, i (discount.id)}
          <fieldset>
            <legend>Discount {i + 1}</legend>
            <div class="stack">
              <label class="field">
                Label
                <input type="text" bind:value={discount.label} placeholder="e.g. Pay on time" />
              </label>
              <fieldset class="plain">
                <legend>Kind</legend>
                <div class="options">
                  <label class="option">
                    <input
                      type="radio"
                      name="discountKind{i}"
                      value="guaranteed"
                      bind:group={discount.kind}
                    />
                    Guaranteed
                  </label>
                  <label class="option">
                    <input
                      type="radio"
                      name="discountKind{i}"
                      value="conditional"
                      bind:group={discount.kind}
                    />
                    Conditional
                  </label>
                </div>
              </fieldset>
              <label class="field">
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
              <fieldset class="plain">
                <legend>Applies to</legend>
                <div class="options">
                  {#each DISCOUNT_COMPONENTS as component (component)}
                    <label class="option">
                      <input type="checkbox" bind:group={discount.components} value={component} />
                      {component === 'usage' ? 'Usage' : 'Supply charge'}
                    </label>
                  {/each}
                </div>
              </fieldset>
              {#if discountErrors[i]}
                <p class="error" role="alert">
                  Select at least one component this discount applies to.
                </p>
              {/if}
              <div class="actions">
                <button type="button" onclick={() => removeDiscount(i)}>Remove discount</button>
              </div>
            </div>
          </fieldset>
        {/each}

        <div class="actions"><button type="button" onclick={addDiscount}>Add discount</button></div>

        {#if discountPercentSum > 100}
          <p class="note">
            These discount percentages sum to over 100% — double-check this is intentional.
          </p>
        {/if}

        <p class="note">
          A guaranteed discount always applies; a conditional discount (e.g. pay-on-time) only
          applies to the best-case total (ADR-0007).
        </p>
      </div>
    </fieldset>

    {#if form.type === 'time_of_use'}
      <fieldset>
        <legend>TOU bands (General usage)</legend>
        <div class="stack">
          {#each form.touBands as band, i (i)}
            <fieldset>
              <legend>Band {i + 1}</legend>
              <div class="stack">
                <label class="field">
                  Label
                  <input type="text" bind:value={band.label} required />
                </label>
                <div class="field-row">
                  <label class="field">
                    Starts
                    <select bind:value={band.startTime}>
                      {#each START_TIME_OPTIONS as t (t)}
                        <option value={t}>{t}</option>
                      {/each}
                    </select>
                  </label>
                  <label class="field">
                    Ends
                    <select bind:value={band.endTime}>
                      {#each END_TIME_OPTIONS as t (t)}
                        <option value={t}>{t}</option>
                      {/each}
                    </select>
                  </label>
                </div>
                <p class="note">
                  Covers up to {formatTime(parseTime(band.endTime) - 1)}
                </p>
                <label class="field">
                  Rate (c/kWh)
                  <input
                    type="number"
                    min="0"
                    step="any"
                    bind:value={band.rateCentsPerKwh}
                    required
                  />
                </label>
                <fieldset class="plain">
                  <legend>Days</legend>
                  <div class="options">
                    {#each TOU_DAYS as day (day)}
                      <label class="option">
                        <input type="checkbox" bind:group={band.days} value={day} />
                        {day}
                      </label>
                    {/each}
                  </div>
                </fieldset>
                <div class="actions">
                  <button type="button" onclick={() => removeBand(i)}>Remove band</button>
                </div>
              </div>
            </fieldset>
          {/each}

          <div class="actions"><button type="button" onclick={addBand}>Add band</button></div>

          <div class="stack">
            <CoverageStrip grid={coverage?.grid ?? []} />
            {#if coverage && !coverage.ok}
              <div class="error" role="alert">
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

    <div class="actions">
      <button type="submit" class="primary" disabled={!formValid}>
        {editingId ? 'Save changes' : 'Create plan'}
      </button>
      {#if editingId}
        <button type="button" onclick={cancelEdit}>Cancel edit</button>
      {/if}
    </div>
  </form>

  <section class="card stack">
    <h3>Import / export</h3>
    <div class="actions">
      <button type="button" onclick={exportAll} disabled={plans.length === 0}>
        Export all plans
      </button>
    </div>
    <label class="field">
      Import plans from a JSON file
      <input type="file" accept=".json,application/json" onchange={onImportFileChange} />
    </label>

    {#if importError}
      <p class="error" role="alert">{importError}</p>
    {/if}

    {#if importResult}
      <div class="stack">
        <fieldset>
          <legend>Import mode</legend>
          <div class="options">
            <label class="option">
              <input type="radio" name="importMode" value="merge" bind:group={importMode} />
              Merge into library
            </label>
            <label class="option">
              <input type="radio" name="importMode" value="replace" bind:group={importMode} />
              Replace whole library
            </label>
          </div>
        </fieldset>

        <!-- svelte-ignore a11y_no_noninteractive_tabindex (keyboard users need to scroll it) -->
        <div class="table-scroll" role="region" aria-label="Plans in this file" tabindex="0">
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
                      <fieldset class="plain">
                        <legend class="sr-only">Choice for {candidate.plan.name}</legend>
                        <div class="options">
                          <label class="option">
                            <input
                              type="radio"
                              name="importChoice{candidate.sourceIndex}"
                              value="skip"
                              bind:group={importChoices[candidate.sourceIndex]}
                            />
                            Skip
                          </label>
                          <label class="option">
                            <input
                              type="radio"
                              name="importChoice{candidate.sourceIndex}"
                              value="keep-both"
                              bind:group={importChoices[candidate.sourceIndex]}
                            />
                            Keep both
                          </label>
                          <label class="option">
                            <input
                              type="radio"
                              name="importChoice{candidate.sourceIndex}"
                              value="overwrite"
                              bind:group={importChoices[candidate.sourceIndex]}
                            />
                            Overwrite
                          </label>
                        </div>
                      </fieldset>
                    {/if}
                  </td>
                </tr>
              {/each}
            </tbody>
          </table>
        </div>

        {#if importMode === 'replace' && confirmingReplace}
          <p>
            {importResult.candidates.filter((c) => c.importable).length} imported plans will replace your
            {plans.length} saved plans.
          </p>
          {#if editRemovedByImport}
            <p class="banner" role="alert">
              You are editing "{editRemovedByImport.name}", which this import will remove. Any
              unsaved changes in the form will be lost.
            </p>
          {/if}
        {/if}
        <!-- Merge has no confirmation step, so there the warning sits above Import. -->
        {#if unsavedEditChangedByImport && (importMode === 'merge' || confirmingReplace)}
          <p class="banner" role="alert">
            You are editing "{unsavedEditChangedByImport.name}", which this import will change. Your
            unsaved changes in the form will be lost.
          </p>
        {/if}
        <div class="actions">
          {#if importMode === 'merge'}
            <button
              type="button"
              class="primary"
              onclick={confirmImport}
              disabled={!importResult.candidates.some((c) => c.importable)}
            >
              Import
            </button>
          {:else if confirmingReplace}
            <button type="button" class="danger solid" onclick={confirmImport}>
              Confirm replace
            </button>
            <button type="button" onclick={() => (confirmingReplace = false)}>Cancel</button>
          {:else}
            <button
              type="button"
              class="danger"
              onclick={() => (confirmingReplace = true)}
              disabled={!importResult.candidates.some((c) => c.importable)}
            >
              Replace whole library
            </button>
          {/if}

          <button type="button" onclick={cancelImport}>Cancel import</button>
        </div>
      </div>
    {/if}
  </section>
</section>

<style>
  .reveal-target {
    scroll-margin-top: var(--space-5);
  }

  /* Not .banner, whose colours mean a warning. */
  .import-result {
    max-width: none;
    padding: var(--space-3) var(--space-4);
    border: 1px solid var(--color-accent);
    border-radius: var(--radius-sm);
    background: var(--color-accent-soft);
    overflow-wrap: anywhere;
  }

  /* Grouping only: the legend is enough, so there is no second box inside the first. */
  fieldset.plain {
    padding: 0;
    border: 0;
  }

  fieldset.plain > legend {
    padding: 0;
    margin-bottom: var(--space-1);
  }

  .plan-form > :global(*) {
    max-width: var(--width-form);
  }

  /* Scrolls on a phone rather than squeezing the messages into a sliver. */
  .table-scroll table {
    min-width: 40rem;
  }

  .plan-list {
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .plan {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-3) var(--space-5);
    padding: var(--space-4) 0;
    border-top: 1px solid var(--color-border);
  }

  .plan:last-child {
    padding-bottom: 0;
  }

  /* An imported plan's name can be one long unbroken word. */
  .plan-details {
    flex: 1 1 16rem;
    min-width: 0;
    overflow-wrap: anywhere;
  }
</style>
