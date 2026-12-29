/**
 * Maps a CDR Get Generic Plan Detail response to a Quokka Plan (ADR-0018). Framework-agnostic
 * (ADR-0013): no Svelte or DOM imports. Phase 2a scope: electricity plans with one whole-year
 * tariff period become a FlatPlan (single rate) or a TouPlan (time of use); everything else is
 * either rejected with a clear reason or listed as "not imported". Nothing is silently dropped.
 *
 * Band Coverage is deliberately not judged here. A TouPlan with a Gap or Overlap is still
 * returned, so the editor can show the named errors and block saving (analyzeCoverage).
 */
import { FULL_DAY, normalizeInclusiveWindow } from '../plan/coverage';
import { TOU_DAYS, type FlatPlan, type Plan, type TouBand, type TouPlan } from '../plan/types';
import {
  FIELD_CL_DAILY_SUPPLY_CHARGE,
  FIELD_CL_UNIT_PRICE,
  FIELD_DAILY_SUPPLY_CHARGE,
  FIELD_FEED_IN_UNIT_PRICE,
  FIELD_SINGLE_RATE_UNIT_PRICE,
  FIELD_TOU_UNIT_PRICE,
  dollarsToInclusiveCents,
} from './gst';

export type MapFailureKind = 'unsupported' | 'unexpected';

export type MapResult =
  | {
      ok: true;
      plan: Plan;
      notImported: string[];
      /** Changes the mapper made to what the CDR said, such as inclusive ends normalised. */
      adjustments: string[];
      /** Choices the mapper made that the user should check before saving. */
      notes: string[];
    }
  | { ok: false; kind: MapFailureKind; message: string };

type Rec = Record<string, unknown>;

function isRecord(value: unknown): value is Rec {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fail(kind: MapFailureKind, message: string): MapResult {
  return { ok: false, kind, message };
}

/** An AmountString is a decimal string such as "0.2416". */
function parseAmount(value: unknown): number | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function isPresent(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (Array.isArray(value)) return value.length > 0;
  if (isRecord(value)) return Object.keys(value).length > 0;
  if (typeof value === 'string') return value.trim() !== '';
  return true;
}

// Parts of the electricity contract that carry money or conditions Quokka cannot represent yet.
// Listed to the user when present. Controlled load and solar feed-in have mappers below.
const NOT_IMPORTED_CONTRACT_PARTS: ReadonlyArray<readonly [string, string]> = [
  ['discounts', 'Discounts (none added)'],
  ['incentives', 'Incentives such as sign-up credits'],
  ['fees', 'Fees such as payment processing or late payment'],
  ['greenPowerCharges', 'Green power charges'],
  ['intrinsicGreenPower', 'Green power included in the plan'],
  ['eligibility', 'Eligibility conditions'],
  ['additionalFeeInformation', 'Additional fee information'],
];

// Contract and plan fields that describe the offer but are not prices; reviewed in the
// retailer's plan documents. Anything outside this set and the sets above is listed as "other",
// so a field added by a later CDS version is flagged instead of vanishing.
const MAPPED_OR_DESCRIPTIVE_CONTRACT_KEYS = new Set([
  'pricingModel',
  'tariffPeriod',
  'timeZone',
  'isFixed',
  'variation',
  'onExpiryDescription',
  'paymentOption',
  'terms',
  'meterTypes',
  'billFrequency',
  'coolingOffDays',
  'termType',
  'benefitPeriod',
  'controlledLoad', // mapControlledLoad
  'solarFeedInTariff', // mapFeedIn
  ...NOT_IMPORTED_CONTRACT_PARTS.map(([key]) => key),
]);

const MAPPED_OR_DESCRIPTIVE_PLAN_KEYS = new Set([
  'planId',
  'effectiveFrom',
  'effectiveTo',
  'lastUpdated',
  'displayName',
  'description',
  'type',
  'fuelType',
  'brand',
  'brandName',
  'applicationUri',
  'additionalInformation',
  'customerType',
  'geography',
  'electricityContract',
  'gasContract',
  'meteringCharges',
]);

// Keys the mapper reads or that only describe a tariff period, its single rate, or one rate.
// Anything else present is listed as "other" so a price field added by a later CDS version
// is flagged, at every level the mapper reads, not only at the top.
const KNOWN_PERIOD_BASE_KEYS = [
  'type',
  'displayName',
  'startDate',
  'endDate',
  'timeZone',
  'dailySupplyChargeType',
  'dailySupplyCharge',
  'rateBlockUType',
  'demandCharges', // listed explicitly below
];
// The rate block a branch reads is known; the other branch's block, if present, is not.
const KNOWN_FLAT_PERIOD_KEYS = new Set([...KNOWN_PERIOD_BASE_KEYS, 'singleRate']);
const KNOWN_TOU_PERIOD_KEYS = new Set([...KNOWN_PERIOD_BASE_KEYS, 'timeOfUseRates']);
const KNOWN_SINGLE_RATE_KEYS = new Set([
  'displayName',
  'description',
  'period',
  'rates',
  'generalUnitPrice', // listed explicitly below
]);
const KNOWN_RATE_KEYS = new Set(['unitPrice', 'measureUnit', 'volume']);
const KNOWN_TOU_RATE_KEYS = new Set([
  'displayName',
  'description',
  'type',
  'period',
  'rates',
  'timeOfUse',
]);
const KNOWN_TIME_WINDOW_KEYS = new Set(['days', 'startTime', 'endTime']);
const KNOWN_CONTROLLED_LOAD_KEYS = new Set([
  'displayName',
  'rateBlockUType',
  'startDate',
  'endDate',
  'singleRate',
]);
const KNOWN_CONTROLLED_LOAD_SINGLE_RATE_KEYS = new Set([
  'displayName',
  'description',
  'period',
  'dailySupplyCharge',
  'rates',
]);
const KNOWN_FEED_IN_KEYS = new Set([
  'displayName',
  'description',
  'startDate',
  'endDate',
  'scheme',
  'payerType',
  'tariffUType',
  'singleTariff',
]);
const KNOWN_SINGLE_TARIFF_KEYS = new Set(['period', 'rates']);
const COVERAGE_INTERVAL_MINUTES = 30;
/** The end date the CDR uses for "no end". */
const OPEN_END_DATE = '9999-12-31';

function otherDetails(record: unknown, known: ReadonlySet<string>, level: string): string[] {
  if (!isRecord(record)) return [];
  return Object.keys(record)
    .filter((key) => !known.has(key) && isPresent(record[key]))
    .map((key) => `Other ${level} detail: ${key}`);
}

/** mm-dd -> day number in a leap year, so 02-29 is valid. */
function dayOfYear(mmdd: string): number | null {
  const m = /^(\d{2})-(\d{2})$/.exec(mmdd);
  if (!m) return null;
  const month = Number(m[1]);
  const day = Number(m[2]);
  const lengths = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (month < 1 || month > 12 || day < 1 || day > lengths[month - 1]) return null;
  return lengths.slice(0, month - 1).reduce((a, b) => a + b, 0) + day;
}

const FEB_28 = 59;
const MAR_1 = 61;

/** True when the period has no dates, or runs the whole year (for example 07-01 to 06-30). */
function coversWholeYear(period: Rec): boolean {
  const { startDate, endDate } = period;
  if (!isPresent(startDate) && !isPresent(endDate)) return true;
  if (typeof startDate !== 'string' || typeof endDate !== 'string') return false;
  const start = dayOfYear(startDate);
  const end = dayOfYear(endDate);
  if (start === null || end === null) return false;
  if (end === FEB_28 && start === MAR_1) return true; // 03-01 to 02-28 in a non-leap year
  return (end % 366) + 1 === start;
}

/** The day values a CDR time window may carry; PUBLIC_HOLIDAYS is the one Quokka cannot model. */
const PUBLIC_HOLIDAYS = 'PUBLIC_HOLIDAYS';

/**
 * Parses a CDR time (ISO 8601 time, CDS 1.36.0 EnergyPlanTariffPeriodV2_timeOfUse) to "HH:MM".
 * Live responses use "HH:MM"; "HHMM" and "HH:MM:00" are valid ISO 8601 and are accepted too.
 * A UTC offset or non-zero seconds are not understood, so they return null and the plan is
 * refused instead of being guessed at. "24:00" is valid only as an end time.
 */
function parseCdrTime(value: unknown, isEnd: boolean): string | null {
  if (typeof value !== 'string') return null;
  const m = /^(\d{2}):?(\d{2})(?::?00)?$/.exec(value.trim());
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (isEnd && hour === 24 && minute === 0) return '24:00';
  if (hour > 23 || minute > 59) return null;
  return `${m[1]}:${m[2]}`;
}

type TouMapResult =
  | { ok: true; bands: TouBand[]; adjustments: string[]; notImported: string[] }
  | { ok: false; kind: MapFailureKind; message: string };

function mapTouBands(period: Rec): TouMapResult {
  const entries = period.timeOfUseRates;
  if (!Array.isArray(entries) || entries.length === 0 || !entries.every(isRecord)) {
    return { ok: false, kind: 'unexpected', message: 'The response did not contain usage rates.' };
  }

  const bands: TouBand[] = [];
  const adjustments = new Set<string>();
  const notImported = new Set<string>();

  for (const [index, entry] of (entries as Rec[]).entries()) {
    const label =
      (typeof entry.displayName === 'string' && entry.displayName.trim()) ||
      (typeof entry.type === 'string' && entry.type) ||
      `Band ${index + 1}`;

    const rates = entry.rates;
    if (!Array.isArray(rates) || rates.length === 0 || !rates.every(isRecord)) {
      return {
        ok: false,
        kind: 'unexpected',
        message: `The usage rate for "${label}" was missing.`,
      };
    }
    const rate = rates[0] as Rec;
    if (rates.length > 1 || isPresent(rate.volume)) {
      return {
        ok: false,
        kind: 'unsupported',
        message: `The "${label}" rate has stepped usage rates, which are not imported. Check the retailer's plan documents.`,
      };
    }
    if (isPresent(rate.measureUnit) && rate.measureUnit !== 'KWH') {
      return {
        ok: false,
        kind: 'unexpected',
        message: `The usage rate for "${label}" is not priced per kWh.`,
      };
    }
    const unitPrice = parseAmount(rate.unitPrice);
    if (unitPrice === null) {
      return {
        ok: false,
        kind: 'unexpected',
        message: `The usage rate for "${label}" was missing or not a number.`,
      };
    }
    const rateCentsPerKwh = dollarsToInclusiveCents(FIELD_TOU_UNIT_PRICE, unitPrice);

    const windows = entry.timeOfUse;
    if (!Array.isArray(windows) || windows.length === 0 || !windows.every(isRecord)) {
      return {
        ok: false,
        kind: 'unexpected',
        message: `The "${label}" rate had no time windows.`,
      };
    }

    for (const detail of otherDetails(entry, KNOWN_TOU_RATE_KEYS, 'time-of-use rate'))
      notImported.add(detail);
    for (const detail of otherDetails(rate, KNOWN_RATE_KEYS, 'rate')) notImported.add(detail);

    for (const window of windows as Rec[]) {
      for (const detail of otherDetails(window, KNOWN_TIME_WINDOW_KEYS, 'time window'))
        notImported.add(detail);

      const rawDays = window.days;
      if (
        !Array.isArray(rawDays) ||
        rawDays.length === 0 ||
        !rawDays.every((d) => (TOU_DAYS as readonly string[]).includes(d) || d === PUBLIC_HOLIDAYS)
      ) {
        return {
          ok: false,
          kind: 'unexpected',
          message: `A time window for "${label}" had days Quokka does not understand.`,
        };
      }
      const days = TOU_DAYS.filter((d) => rawDays.includes(d));
      if (rawDays.includes(PUBLIC_HOLIDAYS)) {
        notImported.add(
          `Public holiday rates ("${label}" lists PUBLIC_HOLIDAYS; Quokka prices a public holiday as the day of the week it falls on)`,
        );
      }
      if (days.length === 0) continue; // a public-holiday-only window has no weekday to place

      // CDS 1.36.0 marks startTime and endTime required, so a missing one is a malformed
      // response, not "all day". Refuse rather than assume.
      const startTime = parseCdrTime(window.startTime, false);
      const endTime = parseCdrTime(window.endTime, true);
      if (startTime === null || endTime === null) {
        return {
          ok: false,
          kind: 'unexpected',
          message: `A time window for "${label}" had a start or end time Quokka could not read.`,
        };
      }
      // CDR publishes the last minute covered ('20:59'); Quokka stores exclusive ends (ADR-0001).
      // An end already on a grid mark is left alone, unless it equals the start: a retailer does
      // not publish a rate that never applies, so that means all day (ADR-0018).
      const stored =
        startTime === endTime
          ? { ...FULL_DAY, fullDay: true }
          : normalizeInclusiveWindow(startTime, endTime, COVERAGE_INTERVAL_MINUTES);
      if (stored.fullDay) {
        adjustments.add(
          `${label} ${startTime} to ${endTime}: this means all day, so it was imported as ${stored.startTime} to ${stored.endTime}.`,
        );
      } else if (stored.endTime !== endTime) {
        adjustments.add(
          `${label} ${startTime} to ${endTime}: ${endTime} is the last minute covered, so the end was changed to ${stored.endTime}.`,
        );
      }
      bands.push({
        label,
        startTime: stored.startTime,
        endTime: stored.endTime,
        rateCentsPerKwh,
        days,
      });
    }
  }

  if (bands.length === 0) {
    return {
      ok: false,
      kind: 'unexpected',
      message: 'The response did not contain any usable time windows.',
    };
  }
  return { ok: true, bands, adjustments: [...adjustments], notImported: [...notImported] };
}

/** The one price per kWh in a list of rates, or why Quokka cannot use it. */
function parseSinglePrice(
  rates: unknown,
): { ok: true; unitPrice: number; rate: Rec } | { ok: false; reason: string } {
  if (!Array.isArray(rates) || rates.length === 0 || !rates.every(isRecord)) {
    return { ok: false, reason: 'the rate could not be read' };
  }
  const rate = rates[0] as Rec;
  if (rates.length > 1 || isPresent(rate.volume)) return { ok: false, reason: 'stepped rates' };
  if (isPresent(rate.measureUnit) && rate.measureUnit !== 'KWH') {
    return { ok: false, reason: 'not priced per kWh' };
  }
  const unitPrice = parseAmount(rate.unitPrice);
  if (unitPrice === null) return { ok: false, reason: 'the rate could not be read' };
  return { ok: true, unitPrice, rate };
}

function entryName(entry: unknown, fallback: string): string {
  const name = isRecord(entry) ? entry.displayName : undefined;
  return (typeof name === 'string' && name.trim()) || fallback;
}

/** A CDR list that is present but not a list becomes one unreadable entry, so it is flagged. */
function entryList(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  return isPresent(value) ? [null] : [];
}

/** These dates say how long a price is valid; they are not seasons, so nothing is refused. */
function endDateNotes(entry: Rec, what: string): string[] {
  const { endDate } = entry;
  if (!isPresent(endDate) || endDate === OPEN_END_DATE) return [];
  return [`${what} is published as ending on ${String(endDate)}. Check that it is still current.`];
}

interface ControlledLoadMapResult {
  rateCentsPerKwh: number;
  supplyCentsPerDay: number;
  notes: string[];
  notImported: string[];
}

/**
 * One rate and one supply charge for both CL1 and CL2 (#77): retailers' CL1 and CL2 prices
 * barely differ, and one value is right whichever circuit the household has mapped. If they do
 * differ the higher is used, so the plan never looks cheaper than it is.
 */
function mapControlledLoad(value: unknown): ControlledLoadMapResult {
  const entries = entryList(value);
  const used: { name: string; rate: number; supply: number }[] = [];
  const notes = new Set<string>();
  const notImported = new Set<string>();

  for (const [index, entry] of entries.entries()) {
    const name = entryName(entry, `Controlled load ${index + 1}`);
    const refuse = (reason: string) => notImported.add(`Controlled load "${name}" (${reason})`);

    if (!isRecord(entry)) {
      refuse('could not be read');
      continue;
    }
    if (entry.rateBlockUType === 'timeOfUseRates') {
      refuse('time-of-use rates');
      continue;
    }
    const singleRate = entry.singleRate;
    if (entry.rateBlockUType !== 'singleRate' || !isRecord(singleRate)) {
      refuse('rate structure not recognised');
      continue;
    }
    const price = parseSinglePrice(singleRate.rates);
    if (!price.ok) {
      refuse(price.reason);
      continue;
    }
    // The supply charge is optional in the CDS, so an absent one is 0.
    const charge = singleRate.dailySupplyCharge;
    const supply = isPresent(charge) ? parseAmount(charge) : 0;
    if (supply === null) {
      refuse('the daily supply charge could not be read');
      continue;
    }

    used.push({
      name,
      rate: dollarsToInclusiveCents(FIELD_CL_UNIT_PRICE, price.unitPrice),
      supply: dollarsToInclusiveCents(FIELD_CL_DAILY_SUPPLY_CHARGE, supply),
    });
    for (const note of endDateNotes(entry, `The controlled load price "${name}"`)) notes.add(note);
    for (const detail of [
      ...otherDetails(entry, KNOWN_CONTROLLED_LOAD_KEYS, 'controlled load'),
      ...otherDetails(
        singleRate,
        KNOWN_CONTROLLED_LOAD_SINGLE_RATE_KEYS,
        'controlled load single rate',
      ),
      ...otherDetails(price.rate, KNOWN_RATE_KEYS, 'controlled load rate'),
    ]) {
      notImported.add(detail);
    }
  }

  if (used.length === 0) {
    if (entries.length > 0) {
      notImported.add('Controlled load rates and supply charges (CL1 and CL2 left at 0)');
    }
    return { rateCentsPerKwh: 0, supplyCentsPerDay: 0, notes: [], notImported: [...notImported] };
  }

  const rate = Math.max(...used.map((u) => u.rate));
  const supply = Math.max(...used.map((u) => u.supply));
  const chosen = [
    `One controlled load rate (${rate} c/kWh) and supply charge (${supply} c/day) were used for both CL1 and CL2. If your current bill shows two different controlled load tariffs, check these values and edit them.`,
  ];
  if (used.some((u) => u.rate !== rate || u.supply !== supply)) {
    const published = used
      .map((u) => `"${u.name}" ${u.rate} c/kWh and ${u.supply} c/day`)
      .join('; ');
    chosen.push(
      `The plan publishes different controlled load prices, so the higher rate and the higher supply charge were each used, even if they come from different tariffs. Published, including GST: ${published}.`,
    );
  }
  if (used.length < entries.length) {
    chosen.push(
      'Another controlled load on this plan could not be used (see "Not imported"). If that one is yours, enter its rate and supply charge.',
    );
  }
  return {
    rateCentsPerKwh: rate,
    supplyCentsPerDay: supply,
    notes: [...chosen, ...notes],
    notImported: [...notImported],
  };
}

interface FeedInMapResult {
  rateCentsPerKwh: number;
  notes: string[];
  notImported: string[];
}

/**
 * The retailer's feed-in rate, when it is one flat rate (#77). Stepped feed-in is published as
 * two retailer tariffs, so more than one is never merged or picked from. A government scheme is
 * paid separately and does not block the retailer's rate.
 */
function mapFeedIn(value: unknown): FeedInMapResult {
  const entries = entryList(value);
  const retailer: { entry: Rec; name: string }[] = [];
  const notImported = new Set<string>();

  for (const [index, entry] of entries.entries()) {
    const name = entryName(entry, `Feed-in ${index + 1}`);
    if (!isRecord(entry)) {
      notImported.add(`Solar feed-in tariff "${name}" (could not be read)`);
    } else if (entry.payerType === 'RETAILER') {
      retailer.push({ entry, name });
    } else if (entry.payerType === 'GOVERNMENT') {
      notImported.add(`Government solar feed-in tariff "${name}" (not added to the feed-in rate)`);
    } else {
      notImported.add(`Solar feed-in tariff "${name}" (payer not recognised)`);
    }
  }

  const none = (): FeedInMapResult => {
    if (entries.length > 0) notImported.add('Solar feed-in tariff (feed-in rate left at 0)');
    return { rateCentsPerKwh: 0, notes: [], notImported: [...notImported] };
  };
  const refuse = (name: string, reason: string): FeedInMapResult => {
    notImported.add(`Solar feed-in tariff "${name}" (${reason})`);
    return none();
  };

  if (retailer.length === 0) return none();
  if (retailer.length > 1) {
    const names = retailer.map((r) => `"${r.name}"`).join(', ');
    notImported.add(
      `${retailer.length} retailer solar feed-in tariffs, such as stepped or time-varying rates (${names})`,
    );
    return none();
  }

  const { entry, name } = retailer[0];
  if (entry.tariffUType === 'timeVaryingTariffs') return refuse(name, 'time-varying rates');
  const singleTariff = entry.singleTariff;
  if (entry.tariffUType !== 'singleTariff' || !isRecord(singleTariff)) {
    return refuse(name, 'rate structure not recognised');
  }
  const price = parseSinglePrice(singleTariff.rates);
  if (!price.ok) return refuse(name, price.reason);

  for (const detail of [
    ...otherDetails(entry, KNOWN_FEED_IN_KEYS, 'solar feed-in'),
    ...otherDetails(singleTariff, KNOWN_SINGLE_TARIFF_KEYS, 'solar feed-in single tariff'),
    ...otherDetails(price.rate, KNOWN_RATE_KEYS, 'solar feed-in rate'),
  ]) {
    notImported.add(detail);
  }
  return {
    rateCentsPerKwh: dollarsToInclusiveCents(FIELD_FEED_IN_UNIT_PRICE, price.unitPrice),
    notes: endDateNotes(entry, `The feed-in rate "${name}"`),
    notImported: [...notImported],
  };
}

export function mapPlanDetail(body: unknown): MapResult {
  const data = isRecord(body) ? body.data : undefined;
  if (!isRecord(data)) {
    return fail('unexpected', 'The response did not contain plan data.');
  }

  const fuelType = data.fuelType;
  if (fuelType === 'GAS') {
    return fail('unsupported', 'This is a gas plan. Quokka compares electricity plans only.');
  }
  const contract = data.electricityContract;
  if (!isRecord(contract)) {
    return fail('unexpected', 'The response did not contain an electricity contract.');
  }

  const pricingModel = typeof contract.pricingModel === 'string' ? contract.pricingModel : '';
  const periods = Array.isArray(contract.tariffPeriod) ? contract.tariffPeriod : [];
  if (periods.length === 0 || !periods.every(isRecord)) {
    return fail('unexpected', 'The response did not contain a usable tariff period.');
  }
  if (periods.length > 1) {
    return fail(
      'unsupported',
      "This plan has more than one tariff period (for example seasonal rates), which is not imported. Check the retailer's plan documents.",
    );
  }

  const period = periods[0] as Rec;
  if (!coversWholeYear(period)) {
    return fail(
      'unsupported',
      "This plan's rates apply to part of the year only (seasonal), which is not imported. Check the retailer's plan documents.",
    );
  }
  const isTou = period.rateBlockUType === 'timeOfUseRates';
  if (period.rateBlockUType !== 'singleRate' && !isTou) {
    return fail(
      'unsupported',
      "This plan's rate structure is not supported (for example demand charges). Check the retailer's plan documents.",
    );
  }
  const isTouModel = pricingModel === 'TIME_OF_USE' || pricingModel === 'TIME_OF_USE_CONT_LOAD';
  const isSingleModel = pricingModel === 'SINGLE_RATE' || pricingModel === 'SINGLE_RATE_CONT_LOAD';
  if (!isTouModel && !isSingleModel) {
    return fail(
      'unsupported',
      "This plan's pricing model is not supported (for example flexible or quota pricing). Check the retailer's plan documents.",
    );
  }
  if (isTouModel !== isTou) {
    return fail(
      'unexpected',
      `This plan's pricing model (${pricingModel}) does not match its rate structure (${String(period.rateBlockUType)}), so Quokka cannot tell how it is priced. Check the retailer's plan documents.`,
    );
  }
  if (period.dailySupplyChargeType === 'BAND') {
    return fail(
      'unsupported',
      "This plan has a banded daily supply charge, which is not imported. Check the retailer's plan documents.",
    );
  }

  const singleRate = period.singleRate;
  let flatUnitPrice = 0;
  let tou: Extract<TouMapResult, { ok: true }> | null = null;
  if (isTou) {
    const mapped = mapTouBands(period);
    if (!mapped.ok) return fail(mapped.kind, mapped.message);
    tou = mapped;
  } else {
    const rates = isRecord(singleRate) && Array.isArray(singleRate.rates) ? singleRate.rates : [];
    if (rates.length === 0 || !rates.every(isRecord)) {
      return fail('unexpected', 'The response did not contain a usage rate.');
    }
    const rate = rates[0] as Rec;
    if (rates.length > 1 || isPresent(rate.volume)) {
      return fail(
        'unsupported',
        "This plan has stepped usage rates, which are not imported. Check the retailer's plan documents.",
      );
    }
    if (isPresent(rate.measureUnit) && rate.measureUnit !== 'KWH') {
      return fail('unexpected', 'The usage rate is not priced per kWh.');
    }
    const unitPrice = parseAmount(rate.unitPrice);
    if (unitPrice === null) {
      return fail('unexpected', 'The usage rate was missing or not a number.');
    }
    flatUnitPrice = unitPrice;
  }

  const supplyCharge = parseAmount(period.dailySupplyCharge);
  if (supplyCharge === null) {
    return fail('unexpected', 'The daily supply charge was missing or not a number.');
  }

  const controlledLoad = mapControlledLoad(contract.controlledLoad);
  const feedIn = mapFeedIn(contract.solarFeedInTariff);
  const notes = [...controlledLoad.notes, ...feedIn.notes];
  const notImported: string[] = [...controlledLoad.notImported, ...feedIn.notImported];
  for (const [key, label] of NOT_IMPORTED_CONTRACT_PARTS) {
    if (isPresent(contract[key])) notImported.push(label);
  }
  if (isPresent(data.meteringCharges)) notImported.push('Metering charges');
  if (isPresent(data.gasContract)) notImported.push('Gas contract (this is a dual-fuel plan)');
  notImported.push(...otherDetails(contract, MAPPED_OR_DESCRIPTIVE_CONTRACT_KEYS, 'contract'));
  notImported.push(...otherDetails(data, MAPPED_OR_DESCRIPTIVE_PLAN_KEYS, 'plan'));
  notImported.push(
    ...otherDetails(
      period,
      isTou ? KNOWN_TOU_PERIOD_KEYS : KNOWN_FLAT_PERIOD_KEYS,
      'tariff period',
    ),
  );
  if (isPresent(period.demandCharges)) notImported.push('Demand charges');

  const base = {
    id: typeof data.planId === 'string' ? data.planId : '',
    name: typeof data.displayName === 'string' ? data.displayName : '',
    retailer: typeof data.brandName === 'string' ? data.brandName : '',
    supply: {
      generalCentsPerDay: dollarsToInclusiveCents(FIELD_DAILY_SUPPLY_CHARGE, supplyCharge),
      cl1CentsPerDay: controlledLoad.supplyCentsPerDay,
      cl2CentsPerDay: controlledLoad.supplyCentsPerDay,
    },
    controlledLoad: {
      cl1RateCentsPerKwh: controlledLoad.rateCentsPerKwh,
      cl2RateCentsPerKwh: controlledLoad.rateCentsPerKwh,
    },
    feedInRateCentsPerKwh: feedIn.rateCentsPerKwh,
    discounts: [],
  };

  if (tou) {
    notImported.push(...tou.notImported);
    const plan: TouPlan = { ...base, type: 'time_of_use', touBands: tou.bands };
    return { ok: true, plan, notImported, adjustments: tou.adjustments, notes };
  }

  notImported.push(...otherDetails(singleRate, KNOWN_SINGLE_RATE_KEYS, 'single rate'));
  const rate = (
    isRecord(singleRate) && Array.isArray(singleRate.rates) ? singleRate.rates[0] : undefined
  ) as Rec;
  notImported.push(...otherDetails(rate, KNOWN_RATE_KEYS, 'rate'));
  if (isPresent(isRecord(singleRate) ? singleRate.generalUnitPrice : undefined)) {
    notImported.push('General unit price for usage above an included amount');
  }
  const plan: FlatPlan = {
    ...base,
    type: 'flat_rate',
    usage: {
      generalRateCentsPerKwh: dollarsToInclusiveCents(FIELD_SINGLE_RATE_UNIT_PRICE, flatUnitPrice),
    },
  };
  return { ok: true, plan, notImported, adjustments: [], notes };
}
