<script lang="ts">
  import { listStoredNmis, loadUsage, loadMapping, loadPlans } from '../lib/storage/persistence';
  import {
    aggregateUsage,
    aggregateWeek,
    needsControlledLoadWeek,
    daysInPeriod,
    priceFlatBill,
    priceTouBill,
    compactToIso,
    CalcError,
    resolveLastQuarter,
    quarterMonthPeriods,
    resolveAnnualPeriod,
    scaleCategoryUsage,
    scaleWeek,
    describeExtrapolation,
    missingDaysOfWeek,
    expectedDaysByDow,
    ANNUAL_DAYS,
    type TimedCategory,
    type Period,
  } from '../lib/calc';
  import { USAGE_CATEGORIES, categoryLabel } from '../lib/mapping/types';
  import { validateBandCoverage } from '../lib/plan/coverage';
  import type { FlatPlan, TouPlan, TouDay } from '../lib/plan/types';
  import { formatCents } from '../lib/format';
  import { rankPlanBills, type RankBasis, type RankedPlanBill } from '../lib/compare/rank';
  import { hourOfDayProfile } from '../lib/usage/shape';
  import NonActualReadsBadge from '../components/NonActualReadsBadge.svelte';
  import UsageShapeChart from '../components/UsageShapeChart.svelte';

  function isTouRow(row: RankedPlanBill): row is RankedPlanBill & { plan: TouPlan } {
    return row.plan.type === 'time_of_use';
  }

  const nmis = listStoredNmis();
  let selectedNmi = $state<string | null>(nmis.length === 1 ? nmis[0] : null);
  const plans = loadPlans();
  const flatPlans = plans.filter((p): p is FlatPlan => p.type === 'flat_rate');
  const touPlans = plans.filter((p): p is TouPlan => p.type === 'time_of_use');
  // The engine refuses to price a TOU plan whose Band Coverage is invalid (calc/tou.ts throws),
  // so those are excluded here rather than crashing `rows` below; invalidTouPlans is surfaced
  // as a visible warning instead of silently vanishing (they still show/edit fine on Plans).
  const priceableTouPlans = touPlans.filter((p) => validateBandCoverage(p.touBands));
  const invalidTouPlans = touPlans.filter((p) => !validateBandCoverage(p.touBands));

  let usage = $derived(selectedNmi ? loadUsage(selectedNmi) : null);
  let mapping = $derived(selectedNmi ? loadMapping(selectedNmi) : null);

  // The date inputs edit these directly (see onchange below); null means "use the full data
  // span". A plain object returned from $derived isn't deeply reactive, so mutating a nested
  // property (e.g. via bind:value={period.start}) would not trigger dependent recomputation —
  // these need to be their own $state.
  let startOverride = $state<string | null>(null);
  let endOverride = $state<string | null>(null);

  // 'custom' means "whatever startOverride/endOverride hold" (the pre-existing behaviour);
  // 'lastQuarter'/'annual' additionally drive those overrides from the resolved preset (see
  // selectPeriodMode below), so the existing clamped `period` derivation needs no change.
  let periodMode = $state<'custom' | 'lastQuarter' | 'annual'>('custom');

  let rankBasis = $state<RankBasis>('bestCase');
  let shapeView = $state<'hourOfDay' | 'band'>('hourOfDay');
  // Defaults to the best-ranked TOU plan; an explicit choice sticks as long as that plan is still
  // priceable. Read as a null sentinel inside a $derived rather than synced back via an $effect,
  // so re-ranking on a basis flip never fights the user's selection.
  let selectedTouPlanId = $state<string | null>(null);

  // Drop any manual date-range edits whenever the selected NMI's usage changes, so the period
  // defaults back to the full data span for the newly selected property.
  $effect(() => {
    void usage;
    startOverride = null;
    endOverride = null;
    periodMode = 'custom';
  });

  function clamp(value: string, min: string, max: string): string {
    if (value < min) return min;
    if (value > max) return max;
    return value;
  }

  // toFixed(1) alone renders any factor under 1.05 as "x1.0" — indistinguishable from "no scaling
  // happened", which reads as a bug rather than the small correction it actually is (a ~350-day
  // sample lands here routinely). Two significant figures for a small factor keeps large ones
  // (e.g. x182.5) just as readable.
  function formatFactor(factor: number): string {
    return factor.toFixed(factor < 10 ? 2 : 1);
  }

  // The full data span (unclamped by any override) that the presets below resolve against.
  let dataSpan = $derived.by(() => {
    if (!usage) return null;
    return { start: compactToIso(usage.firstDate), end: compactToIso(usage.lastDate) };
  });

  // resolveLastQuarter only checks that the quarter's calendar bounds fit inside the data span's
  // endpoints (ADR-0009) — it can't see whether the data actually has readings throughout, so a
  // file with e.g. Jan-Mar and Jul readings but nothing between could otherwise resolve a quarter
  // with an empty middle month. Checked against General specifically, not "any category has any
  // day of data": a fully-covered non-General register (e.g. solar Generation reading every day)
  // must not mask a General gap that shares the same month, the same masking CategoryUsage.
  // daysWithData is itself split per-category to prevent (calc/types.ts).
  let lastQuarterCandidate = $derived(dataSpan ? resolveLastQuarter(dataSpan) : null);
  let lastQuarterPeriod = $derived.by(() => {
    if (!lastQuarterCandidate || !usage || !mapping) return null;
    const monthsHaveData = quarterMonthPeriods(lastQuarterCandidate).every(
      (month) => aggregateUsage(usage, mapping, month).daysWithData.General > 0,
    );
    return monthsHaveData ? lastQuarterCandidate : null;
  });

  // resolveAnnualPeriod only resolves the calendar window (ADR-0006); how much of it is
  // extrapolated is decided per-category from the real aggregation below (periodAgg), not here.
  let annualCandidate = $derived(dataSpan ? resolveAnnualPeriod(dataSpan) : null);

  // Custom resets to the full span (null overrides); the two presets snap the date inputs to
  // their resolved range. Editing a date input directly (onchange below) flips back to 'custom'
  // so a partial manual edit is never misread as a preset with a stale factor.
  function selectPeriodMode(mode: 'custom' | 'lastQuarter' | 'annual') {
    periodMode = mode;
    if (mode === 'custom') {
      startOverride = null;
      endOverride = null;
    } else if (mode === 'lastQuarter' && lastQuarterPeriod) {
      startOverride = lastQuarterPeriod.start;
      endOverride = lastQuarterPeriod.end;
    } else if (mode === 'annual' && annualCandidate) {
      startOverride = annualCandidate.start;
      endOverride = annualCandidate.end;
    }
  }

  // Clamped to the actual data span regardless of what the override holds — the date inputs'
  // min/max are advisory only (a keyboard-typed out-of-range value still fires onchange), and an
  // unclamped override would inflate daysInPeriod (and so the supply charge) past what usage
  // data actually backs.
  let period = $derived.by(() => {
    if (!dataSpan) return null;
    return {
      start: clamp(startOverride ?? dataSpan.start, dataSpan.start, dataSpan.end),
      end: clamp(endOverride ?? dataSpan.end, dataSpan.start, dataSpan.end),
    };
  });

  let periodValid = $derived(!!period && period.start <= period.end);

  // Whether the annual candidate window is the period in force. Gated on the resolved candidate's
  // dates still matching `period` (not just periodMode === 'annual') so a manual date edit — which
  // flips periodMode to 'custom' but could in principle land back on the same range — can never
  // apply extrapolation to numbers it no longer describes.
  let annualActive = $derived(
    periodMode === 'annual' &&
      !!period &&
      !!annualCandidate &&
      period.start === annualCandidate.start &&
      period.end === annualCandidate.end,
  );

  // One category's weekly profile, which TOU pricing needs. aggregateWeek throws CalcError for a
  // register whose interval length doesn't divide the 30-min TOU coverage grid (e.g. an 18-min
  // meter) — caught here rather than taking down the whole screen for a flat-only user with such a
  // meter. In annual mode it is scaled per day-of-week from its own real coverage, against
  // expectedDaysByDow's real calendar split (ADR-0006). A day-of-week with zero samples can't be
  // scaled into existence, so it is reported in `missingDows`.
  function weekFor(category: TimedCategory, p: Period, annual: boolean) {
    const none: TouDay[] = [];
    try {
      const { week, daysByDow } = aggregateWeek(usage!, mapping!, p, category);
      if (!annual) return { week, missingDows: none, error: null };
      return {
        week: scaleWeek(week, daysByDow, expectedDaysByDow(p)),
        missingDows: missingDaysOfWeek(daysByDow),
        error: null,
      };
    } catch (e) {
      if (!(e instanceof CalcError)) throw e;
      return { week: new Map<string, number>(), missingDows: none, error: e.message };
    }
  }

  // aggregateUsage/aggregateWeek depend only on usage/mapping/period, not on any plan's rates, so
  // they're hoisted here and priced per plan below rather than re-aggregated inside a per-plan call
  // — O(data + plans) instead of O(data x plans). The General week is computed unconditionally (the
  // hour-of-day usage-shape chart needs it even with zero TOU plans saved); the Controlled Load one
  // is used only by plans that price it on their regular tariff (ADR-0019).
  //
  // Annual extrapolation (ADR-0006) scales these same aggregated inputs — per category
  // (scaleCategoryUsage) and per day-of-week (weekFor) from their own real coverage, never one
  // blanket factor — rather than adding a second pricing path; priceFlatBill/priceTouBill below are
  // unchanged.
  let periodAgg = $derived.by(() => {
    if (!usage || !mapping || !period || !periodValid) return null;
    const agg = aggregateUsage(usage, mapping, period);
    const sampledDays = daysInPeriod(period);

    return {
      period,
      days: annualActive ? ANNUAL_DAYS : sampledDays,
      sampledDays,
      agg: annualActive ? scaleCategoryUsage(agg) : agg,
      general: weekFor('General', period, annualActive),
      controlledLoad: weekFor('ControlledLoad', period, annualActive),
      extrapolation: annualActive ? describeExtrapolation(agg) : null,
    };
  });

  // Per-category data-coverage shortfalls within the period in force (kept per-category, not
  // unioned, so a fully-covered register — e.g. solar Generation — can't mask a gap in a
  // different mapped category, like a General meter swap, that happens to share the period).
  let coverageGaps = $derived.by(() => {
    if (!periodAgg) return [];
    const { agg, sampledDays } = periodAgg;
    return USAGE_CATEGORIES.filter(
      (category) => agg.mappedCategories[category] && agg.daysWithData[category] < sampledDays,
    ).map((category) => ({ category, daysWithData: agg.daysWithData[category] }));
  });

  // TOU plans that price controlled load on their regular tariff, but can't because its weekly
  // profile is unusable. Left out for the same reason as below: a bill missing that usage, or part
  // of it, would be understated.
  let controlledLoadExcluded = $derived.by(() => {
    if (!periodAgg) return [];
    const { agg, controlledLoad } = periodAgg;
    if (!controlledLoad.error && controlledLoad.missingDows.length === 0) return [];
    return priceableTouPlans.filter((plan) => needsControlledLoadWeek(plan, agg));
  });

  // Pricing a TOU plan against an empty General week (the error case) would silently return a
  // supply-plus-controlled-load bill — a wrong number presented with full confidence, the one
  // failure mode a money tool can't have — so every TOU plan is excluded from rows, not just the
  // ones with invalid Band Coverage. The same applies when annual mode has no General data for
  // one or more days of the week (missingDows non-empty): scaleWeek can't project those
  // days from nothing, so any band scheduled on them prices at $0, dragging that TOU plan's total
  // down by an amount that has nothing to do with its rates — while every flat plan in the same
  // list is scaled off the full General category total. Ranking the two bases against each other
  // silently inverts which plan looks cheapest (round-2 review finding #1), so TOU plans are
  // excluded here too rather than shown understated; the missingDows banner below explains why.
  let rows = $derived.by(() => {
    if (!periodAgg) return [];
    const { period: p, days, agg, general, controlledLoad, extrapolation } = periodAgg;
    const flatRows = flatPlans.map((plan) => ({
      plan,
      bill: priceFlatBill(plan, agg, days, p, extrapolation),
    }));
    const touRows =
      general.error || general.missingDows.length > 0
        ? []
        : priceableTouPlans
            .filter((plan) => !controlledLoadExcluded.includes(plan))
            .map((plan) => ({
              plan,
              bill: priceTouBill(
                plan,
                agg,
                general.week,
                days,
                p,
                extrapolation,
                controlledLoad.week,
              ),
            }));
    return [...flatRows, ...touRows];
  });

  let rankedRows = $derived(rankPlanBills(rows, rankBasis));

  // What the cheapest plan saves against the next price up, on the basis in force. Null when there
  // is no dearer plan: one plan, or every plan ties.
  let savingCents = $derived(rankedRows.find((r) => r.deltaCents > 0)?.deltaCents ?? null);
  let cheapestIsTied = $derived(rankedRows.filter((r) => r.isCheapest).length > 1);

  let controlledLoadApplicable = $derived(periodAgg?.agg.mappedCategories.ControlledLoad ?? false);

  // Suppressed under the same condition as the TOU rows above (missingDows non-empty): this
  // chart's absolute kWh comes from the same per-day-of-week-scaled generalWeek a TOU plan would
  // be priced against, so it carries the identical understatement for whichever day-of-week has
  // no data — showing it here would contradict the exclusion rationale above.
  let hourOfDayData = $derived(
    periodAgg && !periodAgg.general.error && periodAgg.general.missingDows.length === 0
      ? hourOfDayProfile(periodAgg.general.week).map((value, hour) => ({
          label: `${hour}:00`,
          value,
        }))
      : [],
  );

  let touRows = $derived(rankedRows.filter(isTouRow));
  let bestRankedTouId = $derived(touRows[0]?.plan.id ?? null);
  let effectiveTouPlanId = $derived(
    selectedTouPlanId && touRows.some((r) => r.plan.id === selectedTouPlanId)
      ? selectedTouPlanId
      : bestRankedTouId,
  );
  let selectedTouBands = $derived(
    touRows.find((r) => r.plan.id === effectiveTouPlanId)?.bill.bands ?? [],
  );
  let bandSharePercent = $derived.by(() => {
    const total = selectedTouBands.reduce((sum, b) => sum + b.kwh, 0);
    return selectedTouBands.map((b) => ({
      label: b.label,
      value: total > 0 ? (b.kwh / total) * 100 : 0,
    }));
  });
</script>

<section class="stack loose">
  <div>
    <h2>Compare</h2>
    <p class="note">All rates are GST-inclusive.</p>
  </div>

  {#if nmis.length === 0}
    <p class="empty" role="alert">
      No usage data yet — import a NEM12 file on the Usage data tab first.
    </p>
  {:else}
    {#if nmis.length > 1}
      <fieldset>
        <legend>Pick a property to compare</legend>
        <div class="options">
          {#each nmis as nmi (nmi)}
            <label class="option">
              <input
                type="radio"
                name="compare-nmi"
                value={nmi}
                checked={selectedNmi === nmi}
                onchange={() => (selectedNmi = nmi)}
              />
              {nmi}
            </label>
          {/each}
        </div>
      </fieldset>
    {/if}

    {#if selectedNmi}
      {#if !usage}
        <p class="empty" role="alert">No usage data stored for {selectedNmi}.</p>
      {:else if !mapping}
        <p class="empty" role="alert">
          Complete the Register Mapping for {selectedNmi} on the Usage data tab first.
        </p>
      {:else if flatPlans.length === 0 && touPlans.length === 0}
        <p class="empty" role="alert">Create a plan on the Plans tab first.</p>
      {:else if period}
        <div class="card stack">
          <fieldset>
            <legend>Billing period</legend>
            <div class="options">
              <label class="option">
                <input
                  type="radio"
                  name="periodMode"
                  value="custom"
                  checked={periodMode === 'custom'}
                  onchange={() => selectPeriodMode('custom')}
                />
                Custom
              </label>
              <label class="option">
                <input
                  type="radio"
                  name="periodMode"
                  value="lastQuarter"
                  checked={periodMode === 'lastQuarter'}
                  disabled={!lastQuarterPeriod}
                  onchange={() => selectPeriodMode('lastQuarter')}
                />
                Last quarter
              </label>
              <label class="option">
                <input
                  type="radio"
                  name="periodMode"
                  value="annual"
                  checked={periodMode === 'annual'}
                  onchange={() => selectPeriodMode('annual')}
                />
                Annual
              </label>
            </div>
          </fieldset>
          {#if !lastQuarterPeriod}
            <p class="note">
              Last quarter needs 3 complete calendar months of data; this property doesn't have
              enough yet.
            </p>
          {/if}

          <!-- `|| null` (not just the raw value): clearing a date input via backspace fires
             onchange with '', which would otherwise bypass the ?? default above and feed an
             unparseable date into daysInPeriod. Editing either date directly always drops back to
             'custom' — a partial manual edit must never be read as a preset with a stale factor. -->
          <div class="field-row period">
            <label class="field">
              Start
              <input
                type="date"
                min={dataSpan?.start}
                max={dataSpan?.end}
                value={period.start}
                onchange={(e) => {
                  startOverride = e.currentTarget.value || null;
                  periodMode = 'custom';
                }}
              />
            </label>
            <label class="field">
              End
              <input
                type="date"
                min={dataSpan?.start}
                max={dataSpan?.end}
                value={period.end}
                onchange={(e) => {
                  endOverride = e.currentTarget.value || null;
                  periodMode = 'custom';
                }}
              />
            </label>
          </div>

          {#if !periodValid}
            <p class="error" role="alert">The start date must not be after the end date.</p>
          {/if}
        </div>

        {#if periodValid && periodAgg}
          <p class="note">
            Billing {period.start} to {period.end} ({periodAgg.days} day{periodAgg.days === 1
              ? ''
              : 's'} for the supply charge{#if periodAgg.extrapolation}, normalised from {periodAgg
                .extrapolation.sampledDays} sampled day{periodAgg.extrapolation.sampledDays === 1
                ? ''
                : 's'}{/if}).
          </p>

          <!-- These advisory paragraphs are static on render, not mid-interaction interruptions,
               so they intentionally carry no role="alert": several can appear in the same tick
               (extrapolation banner + missing-days banner + one line per gappy category), and
               stacking several assertive live regions just means a screen reader user hears
               fragments of the last one rather than each in turn. They're already visible and in
               document order, which is enough. -->
          {#if periodAgg.extrapolation}
            <p class="banner">
              <strong>Estimated annual figure.</strong> Based on {periodAgg.extrapolation
                .sampledDays}
              day{periodAgg.extrapolation.sampledDays === 1 ? '' : 's'} of General data within {period.start}
              to {period.end}, scaled x{formatFactor(periodAgg.extrapolation.factor)} to a 365-day year.
              This is an extrapolated estimate, not a measured annual bill — it may be seasonally biased
              (e.g. a winter-only sample over-weights heating), or understated if the shortfall reflects
              a data gap rather than a genuinely short history.
            </p>
          {/if}

          {#if periodAgg.general.missingDows.length > 0}
            <p class="banner">
              <strong>Time-of-use plans excluded from this estimate.</strong> No General data for {periodAgg.general.missingDows.join(
                ', ',
              )} in the sampled period — projecting a time-of-use bill would price every band scheduled
              on {periodAgg.general.missingDows.length === 1 ? 'that day' : 'those days'} at $0, understating
              it against the flat-rate plans in the same list. Switch to Custom or Last quarter to see
              time-of-use pricing for this property, or import data covering every day of the week.
            </p>
          {/if}

          {#each coverageGaps as gap (gap.category)}
            <p class="banner">
              {categoryLabel(gap.category)}: {periodAgg.sampledDays - gap.daysWithData} of {periodAgg.sampledDays}
              days in this period have no data —
              {#if periodAgg.extrapolation}
                the annual estimate projects from the remaining {gap.daysWithData} day{gap.daysWithData ===
                1
                  ? ''
                  : 's'}, so it assumes the missing days resemble them.
              {:else}
                totals are understated by that shortfall.
              {/if}
            </p>
          {/each}

          <NonActualReadsBadge days={periodAgg.agg.nonActualDayCount} />

          {#if controlledLoadExcluded.length > 0 && !periodAgg.general.error && periodAgg.general.missingDows.length === 0}
            <p class="banner">
              <strong>Not shown: {controlledLoadExcluded.map((p) => p.name).join(', ')}.</strong>
              A plan with no controlled load rate prices that usage by time of use, and it cannot be done
              here.
              {#if periodAgg.controlledLoad.error}
                {periodAgg.controlledLoad.error}
              {:else}
                There is no Controlled Load data for {periodAgg.controlledLoad.missingDows.join(
                  ', ',
                )}
                in the sampled period. Switch to Custom or Last quarter to see these plans.
              {/if}
            </p>
          {/if}

          {#if invalidTouPlans.length > 0}
            <p class="banner" role="alert">
              {invalidTouPlans.length} time-of-use plan{invalidTouPlans.length === 1 ? '' : 's'}
              {invalidTouPlans.length === 1 ? "isn't" : "aren't"} shown here — Band Coverage is invalid.
              Fix on the Plans tab: {invalidTouPlans.map((p) => p.name).join(', ')}.
            </p>
          {/if}
          {#if periodAgg.general.error}
            <p class="banner" role="alert">
              Time-of-use plans can't be priced for this property's data: {periodAgg.general.error}
            </p>
          {/if}

          {#if !controlledLoadApplicable}
            <p class="note">
              Controlled Load: not applicable (no controlled-load circuit). Any controlled-load
              charge on these plans contributed $0 to every total, because no register is mapped to
              Controlled Load for this property. Change this on the Usage data tab.
            </p>
          {/if}

          <fieldset>
            <legend>Rank by</legend>
            <div class="options">
              <label class="option">
                <input type="radio" name="rankBasis" value="bestCase" bind:group={rankBasis} />
                Best-case total
              </label>
              <label class="option">
                <input type="radio" name="rankBasis" value="guaranteed" bind:group={rankBasis} />
                Guaranteed total
              </label>
            </div>
          </fieldset>

          <p>
            {#if rankBasis === 'bestCase'}
              Ranked by <strong>best-case total</strong>. Best case assumes every conditional
              discount (e.g. pay-on-time) is met. The guaranteed total — what you pay if you miss
              them — is shown on every card.
            {:else}
              Ranked by <strong>guaranteed total</strong>. The guaranteed total is what you pay
              regardless of any conditional discount. The best-case total — if you meet every
              condition — is shown on every card too.
            {/if}
          </p>

          <ol class="ranking">
            {#each rankedRows as { plan, bill, rank, isCheapest, deltaCents } (plan.id)}
              <li>
                <article class="card bill" class:cheapest={isCheapest}>
                  <div class="stack headline">
                    <h3>
                      <span class="rank">#{rank}</span>
                      {plan.name} <span class="retailer">({plan.retailer})</span>
                      {#if isCheapest}<span class="tag cheapest-tag">Cheapest</span>{/if}
                      {#if bill.extrapolation}
                        <span class="tag estimated-tag">Estimated</span>
                      {/if}
                    </h3>
                    <dl class="totals">
                      <dt class="total-label" class:emphasis={rankBasis === 'guaranteed'}>
                        Guaranteed total
                      </dt>
                      <dd class="total" class:emphasis={rankBasis === 'guaranteed'}>
                        {formatCents(bill.guaranteedTotalCents)}
                      </dd>
                      <dt class="total-label" class:emphasis={rankBasis === 'bestCase'}>
                        Best-case total
                      </dt>
                      <dd class="total" class:emphasis={rankBasis === 'bestCase'}>
                        {formatCents(bill.bestCaseTotalCents)}
                      </dd>
                    </dl>
                    {#if isCheapest}
                      {#if savingCents !== null}
                        <p class="saving">
                          {#if cheapestIsTied}
                            Tied for cheapest: {formatCents(savingCents)} less than the next dearer plan
                          {:else}
                            Saves {formatCents(savingCents)} against the next cheapest plan
                          {/if}
                        </p>
                      {/if}
                    {:else}
                      <p class="delta">+{formatCents(deltaCents)} vs cheapest</p>
                    {/if}
                  </div>
                  <dl class="breakdown">
                    <dt>Supply</dt>
                    <dd>{formatCents(bill.supplyCents)}</dd>

                    <dt>General usage</dt>
                    <dd>{formatCents(bill.generalUsageCents)}</dd>
                    {#if bill.bands}
                      <dd class="sub-wrap">
                        <ul class="sub">
                          {#each bill.bands as band, i (i)}
                            <li>{band.label}: {formatCents(band.cents)}</li>
                          {/each}
                        </ul>
                      </dd>
                    {/if}

                    {#if controlledLoadApplicable}
                      <dt>
                        Controlled Load{#if bill.controlledLoadCircuits > 1}
                          ({bill.controlledLoadCircuits} circuits){/if}
                      </dt>
                      <dd>{formatCents(bill.controlledLoadCents)}</dd>
                      {#if bill.controlledLoadPricing === 'regularTariff'}
                        <dd class="sub-wrap">
                          <ul class="sub">
                            <li>Priced on the regular tariff: no controlled load rate</li>
                            {#each bill.controlledLoadBands ?? [] as band, i (i)}
                              <li>{band.label}: {formatCents(band.cents)}</li>
                            {/each}
                          </ul>
                        </dd>
                      {:else if bill.controlledLoadCircuits > 1 && plan.supply.controlledLoadCentsPerDay > 0}
                        <dd class="sub-wrap">
                          <ul class="sub">
                            <li>Supply above includes one controlled load charge per circuit</li>
                          </ul>
                        </dd>
                      {/if}
                    {/if}

                    <dt>Solar credit</dt>
                    <dd>{formatCents(-bill.solarCreditCents)}</dd>

                    <dt>Discounts</dt>
                    <dd>
                      {#if bill.discountLines.length === 0}
                        None
                      {:else}
                        {formatCents(
                          -(bill.guaranteedDiscountCents + bill.conditionalDiscountCents),
                        )}
                      {/if}
                    </dd>
                    {#if bill.discountLines.length > 0}
                      <dd class="sub-wrap">
                        <ul class="sub">
                          {#each bill.discountLines as line, i (i)}
                            <li>
                              {line.label ||
                                (line.kind === 'guaranteed' ? 'Guaranteed' : 'Conditional')}
                              ({line.kind}): {formatCents(-line.cents)}
                            </li>
                          {/each}
                        </ul>
                      </dd>
                    {/if}
                  </dl>
                </article>
              </li>
            {/each}
          </ol>

          <div class="card stack">
            <fieldset>
              <legend>Usage shape</legend>
              <div class="options">
                <label class="option">
                  <input type="radio" name="shapeView" value="hourOfDay" bind:group={shapeView} />
                  kWh by hour of day
                </label>
                <label class="option">
                  <input
                    type="radio"
                    name="shapeView"
                    value="band"
                    bind:group={shapeView}
                    disabled={touRows.length === 0}
                  />
                  % of general usage per TOU band
                </label>
              </div>
            </fieldset>

            {#if shapeView === 'hourOfDay'}
              {#if periodAgg.general.error}
                <p class="note">Usage shape chart unavailable: {periodAgg.general.error}</p>
              {:else if periodAgg.general.missingDows.length > 0}
                <p class="note">
                  Usage shape chart unavailable: no General data for {periodAgg.general.missingDows.join(
                    ', ',
                  )} in the sampled period, so an annual hour-of-day projection would be incomplete.
                </p>
              {:else}
                <UsageShapeChart
                  data={hourOfDayData}
                  format={(v) => `${v.toFixed(1)} kWh`}
                  valueLabel={periodAgg.extrapolation
                    ? 'General kWh (estimated annual)'
                    : 'General kWh'}
                  categoryLabel="Hour of day"
                  tickEvery={3}
                />
              {/if}
            {:else if touRows.length > 0}
              <label class="field tou-plan">
                TOU plan
                <select
                  value={effectiveTouPlanId}
                  onchange={(e) => (selectedTouPlanId = e.currentTarget.value)}
                >
                  {#each touRows as { plan } (plan.id)}
                    <option value={plan.id}>{plan.name}</option>
                  {/each}
                </select>
              </label>
              <UsageShapeChart
                data={bandSharePercent}
                format={(v) => `${v.toFixed(1)}%`}
                valueLabel="% of general usage"
                categoryLabel="TOU band"
              />
            {:else}
              <!-- A disabled radio doesn't reset shapeView on its own — e.g. narrowing the period
                 or switching property can drop touRows to zero while 'band' is still selected. -->
              <p class="note">
                No priceable time-of-use plan is available to show band share for this property and
                period.
              </p>
            {/if}
          </div>
        {/if}
      {/if}
    {/if}
  {/if}
</section>

<style>
  .period {
    max-width: var(--width-form);
  }

  .tou-plan {
    max-width: 20rem;
  }

  ol.ranking {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--space-4);
    margin: 0;
    padding: 0;
    list-style: none;
  }

  .bill {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: var(--space-4);
  }

  .bill.cheapest {
    /* The second pixel is a shadow, so the content lines up with the other cards. */
    border-color: var(--color-accent);
    box-shadow: inset 0 0 0 1px var(--color-accent);
    background: var(--color-accent-soft);
  }

  .headline {
    align-content: start;
    gap: var(--space-3);
  }

  h3 {
    overflow-wrap: anywhere;
  }

  .rank,
  .retailer {
    color: var(--color-muted);
    font-weight: 400;
  }

  .retailer {
    font-size: var(--text-sm);
  }

  .tag {
    display: inline-block;
    margin-left: var(--space-1);
    padding: 0 var(--space-2);
    border: 1px solid;
    border-radius: var(--radius-pill);
    font-size: var(--text-sm);
    font-weight: 600;
    line-height: 1.5;
  }

  .cheapest-tag {
    border-color: var(--color-accent);
    background: var(--color-accent);
    color: var(--color-on-accent);
  }

  .estimated-tag {
    border-color: var(--color-warning);
    background: var(--color-warning-soft);
  }

  dl {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    align-items: baseline;
    align-content: start;
    gap: var(--space-1) var(--space-4);
    margin: 0;
  }

  dt {
    color: var(--color-muted);
  }

  dd {
    margin: 0;
    text-align: right;
    font-variant-numeric: tabular-nums;
  }

  dd.sub-wrap {
    grid-column: 1 / -1;
    text-align: left;
  }

  ul.sub {
    margin: 0;
    padding-left: var(--space-5);
    color: var(--color-muted);
    font-size: var(--text-sm);
  }

  /* The total the list is ranked by leads; the other stays in view beside its label. */
  .total {
    font-weight: 600;
  }

  .total-label.emphasis {
    color: var(--color-text);
    font-weight: 600;
  }

  .total.emphasis {
    font-size: var(--text-xl);
    font-weight: 700;
    line-height: 1.25;
  }

  .cheapest .total.emphasis {
    font-size: var(--text-2xl);
  }

  .saving {
    color: var(--color-accent-strong);
    font-size: var(--text-lg);
    font-weight: 700;
  }

  .delta {
    color: var(--color-muted);
    font-weight: 600;
  }

  .breakdown {
    padding-top: var(--space-4);
    border-top: 1px solid var(--color-border);
  }

  /* Wide enough for the totals and the breakdown side by side. */
  @media (min-width: 48rem) {
    .bill {
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: var(--space-6);
    }

    .breakdown {
      padding: 0 0 0 var(--space-6);
      border-top: 0;
      border-left: 1px solid var(--color-border);
    }
  }
</style>
