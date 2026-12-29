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
import {
  TOU_DAYS,
  type Discount,
  type DiscountComponent,
  type DiscountKind,
  type FlatPlan,
  type Plan,
  type TouBand,
  type TouPlan,
} from '../plan/types';
import {
  FIELD_CL_DAILY_SUPPLY_CHARGE,
  FIELD_CL_UNIT_PRICE,
  FIELD_DAILY_SUPPLY_CHARGE,
  FIELD_FEED_IN_TIME_VARYING_UNIT_PRICE,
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
// Listed to the user when present. Controlled load, solar feed-in and discounts have mappers below.
const NOT_IMPORTED_CONTRACT_PARTS: ReadonlyArray<readonly [string, string]> = [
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
  'discounts', // mapDiscounts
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
]);
const KNOWN_SINGLE_TARIFF_KEYS = new Set(['period', 'rates']);
// The time windows are not read: the lowest rate is used whenever it applies (ADR-0019).
const KNOWN_TIME_VARYING_KEYS = new Set([
  'type',
  'displayName',
  'period',
  'rates',
  'timeVariations',
]);
// The block for the discount's own method is known; another method's block is not.
const KNOWN_DISCOUNT_KEYS = [
  'displayName',
  'description',
  'type',
  'category',
  'endDate',
  'methodUType',
];
const KNOWN_PERCENT_DISCOUNT_KEYS = new Set(['rate']);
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
export function entryList(value: unknown): unknown[] {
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
  /** The rate of each controlled load Quokka could use, in published order. */
  usedRatesCentsPerKwh: number[];
  notes: string[];
  notImported: string[];
}

const CL_ON_REGULAR_TARIFF = 'controlled load usage will be priced on the regular tariff';

/**
 * One controlled load rate and supply charge (#77, ADR-0019). Where a plan publishes several that
 * differ (usually one tariff per circuit) the higher of each is used, so the plan never looks
 * cheaper than it is. With none Quokka can use, both stay 0, which the calc engine reads as "not
 * offered".
 */
export function mapControlledLoad(value: unknown): ControlledLoadMapResult {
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
    const note =
      entries.length === 0
        ? `This plan lists no controlled load, so ${CL_ON_REGULAR_TARIFF}.`
        : `Quokka could not use this plan's controlled load (see "Not imported"), so ${CL_ON_REGULAR_TARIFF}. If you know its rate and supply charge, enter them.`;
    return {
      rateCentsPerKwh: 0,
      supplyCentsPerDay: 0,
      usedRatesCentsPerKwh: [],
      notes: [note],
      notImported: [...notImported],
    };
  }

  const rate = Math.max(...used.map((u) => u.rate));
  const supply = Math.max(...used.map((u) => u.supply));
  const chosen = [
    rate === 0
      ? `This plan publishes a controlled load rate of 0, which Quokka reads as not offered, so ${CL_ON_REGULAR_TARIFF}.`
      : `A controlled load rate of ${rate} c/kWh and supply charge of ${supply} c/day were filled in. The supply charge is billed once for each controlled load circuit. If your current bill shows a different controlled load tariff, check these values and edit them.`,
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
    usedRatesCentsPerKwh: used.map((u) => u.rate),
    notes: [...chosen, ...notes],
    notImported: [...notImported],
  };
}

interface FeedInMapResult {
  rateCentsPerKwh: number;
  notes: string[];
  notImported: string[];
}

/** One published feed-in price. `volume` is the cap on a step of a stepped tariff. */
interface FeedInRate {
  unitPrice: number;
  cents: number;
  volume: unknown;
}

/** The rates of a single tariff, or of one time window of a time-varying tariff. */
interface FeedInPriceList {
  name: string;
  /**
   * Lists with the same key are steps of one price: all the single tariffs, or the time windows
   * that cover the same hours. A window that does not say when it applies is its own key.
   */
  stepsKey: string | Rec;
  timeVarying: boolean;
  rates: FeedInRate[];
}

type FeedInEntryResult =
  { ok: true; lists: FeedInPriceList[]; otherDetails: string[] } | { ok: false; reason: string };

function readFeedInRates(
  value: unknown,
  field: string,
  other: string[],
): { ok: true; rates: FeedInRate[] } | { ok: false; reason: string } {
  if (!Array.isArray(value) || value.length === 0 || !value.every(isRecord)) {
    return { ok: false, reason: 'the rate could not be read' };
  }
  const rates: FeedInRate[] = [];
  for (const rate of value as Rec[]) {
    if (isPresent(rate.measureUnit) && rate.measureUnit !== 'KWH') {
      return { ok: false, reason: 'not priced per kWh' };
    }
    const unitPrice = parseAmount(rate.unitPrice);
    if (unitPrice === null) return { ok: false, reason: 'the rate could not be read' };
    other.push(...otherDetails(rate, KNOWN_RATE_KEYS, 'solar feed-in rate'));
    rates.push({
      unitPrice,
      cents: dollarsToInclusiveCents(field, unitPrice),
      volume: rate.volume,
    });
  }
  return { ok: true, rates };
}

/** When a time-varying window applies, in an order-independent form, or null if it does not say. */
function timeWindowsKey(window: Rec): string | null {
  const { timeVariations } = window;
  const saysWhen = (v: unknown) => isRecord(v) && Array.isArray(v.days) && v.days.length > 0;
  if (!Array.isArray(timeVariations) || timeVariations.length === 0) return null;
  if (!timeVariations.every(saysWhen)) return null;
  return (timeVariations as (Rec & { days: unknown[] })[])
    .map((v) => `${[...v.days].sort().join(',')}@${String(v.startTime)}-${String(v.endTime)}`)
    .sort()
    .join('|');
}

function readFeedInEntry(entry: Rec, name: string): FeedInEntryResult {
  const notRecognised: FeedInEntryResult = { ok: false, reason: 'rate structure not recognised' };
  const lists: FeedInPriceList[] = [];
  const other: string[] = [];
  const known = (block: string) => new Set([...KNOWN_FEED_IN_KEYS, block]);

  if (entry.tariffUType === 'singleTariff') {
    const tariff = entry.singleTariff;
    if (!isRecord(tariff)) return notRecognised;
    other.push(...otherDetails(entry, known('singleTariff'), 'solar feed-in'));
    other.push(...otherDetails(tariff, KNOWN_SINGLE_TARIFF_KEYS, 'solar feed-in single tariff'));
    const read = readFeedInRates(tariff.rates, FIELD_FEED_IN_UNIT_PRICE, other);
    if (!read.ok) return read;
    lists.push({ name, stepsKey: 'single', timeVarying: false, rates: read.rates });
  } else if (entry.tariffUType === 'timeVaryingTariffs') {
    const windows = entry.timeVaryingTariffs;
    if (!Array.isArray(windows) || windows.length === 0 || !windows.every(isRecord)) {
      return notRecognised;
    }
    other.push(...otherDetails(entry, known('timeVaryingTariffs'), 'solar feed-in'));
    for (const [index, window] of (windows as Rec[]).entries()) {
      other.push(
        ...otherDetails(window, KNOWN_TIME_VARYING_KEYS, 'solar feed-in time-varying tariff'),
      );
      const read = readFeedInRates(window.rates, FIELD_FEED_IN_TIME_VARYING_UNIT_PRICE, other);
      if (!read.ok) return read;
      const windowName = entryName(window, String(window.type ?? `window ${index + 1}`));
      lists.push({
        name: `${name} (${windowName})`,
        stepsKey: timeWindowsKey(window) ?? window,
        timeVarying: true,
        rates: read.rates,
      });
    }
  } else {
    return notRecognised;
  }
  return { ok: true, lists, otherDetails: other };
}

/**
 * Units above a volume cap have no published price, so steps that are all capped leave the lowest
 * rate unknown. A stepped feed-in is published as one tariff per step, so steps are gathered
 * across tariffs: all the single tariffs, or the time-varying ones that cover the same hours.
 */
function hasUnpricedUnits(lists: FeedInPriceList[]): boolean {
  const steps = new Map<string | Rec, FeedInRate[]>();
  for (const list of lists) {
    steps.set(list.stepsKey, [...(steps.get(list.stepsKey) ?? []), ...list.rates]);
  }
  return [...steps.values()].some((rates) => rates.every((r) => isPresent(r.volume)));
}

/**
 * The retailer's feed-in rate. Where there is more than one rate (stepped or time-varying) the
 * lowest is used, so the solar credit is never overstated (ADR-0019). If any rate is unreadable
 * the lowest is unknown, so the rate stays 0. A government scheme is paid separately and does not
 * block the retailer's rate.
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
  if (retailer.length === 0) return none();

  const lists: FeedInPriceList[] = [];
  const other: string[] = [];
  let unreadable = false;
  for (const { entry, name } of retailer) {
    const read = readFeedInEntry(entry, name);
    if (read.ok) {
      lists.push(...read.lists);
      other.push(...read.otherDetails);
    } else {
      notImported.add(`Solar feed-in tariff "${name}" (${read.reason})`);
      unreadable = true;
    }
  }
  if (unreadable) return none();
  if (hasUnpricedUnits(lists)) {
    const names = lists.map((l) => `"${l.name}"`).join(', ');
    notImported.add(
      `Solar feed-in tariff ${names} (only capped rates, so the price above the cap is unknown)`,
    );
    return none();
  }

  for (const detail of other) notImported.add(detail);
  const rates = lists.flatMap((list) => list.rates.map((rate) => ({ ...rate, list })));
  const lowest = Math.min(...rates.map((r) => r.cents));
  const notes = new Set<string>();
  if (rates.length > 1 || rates[0].list.timeVarying) {
    const published = rates
      .map((r) => {
        const cap = isPresent(r.volume) ? ` up to ${String(r.volume)} kWh` : '';
        return `"${r.list.name}" ${r.cents} c/kWh${cap}`;
      })
      .join('; ');
    notes.add(
      `This plan's feed-in is stepped or time-varying, so the lowest published rate (${lowest} c/kWh) was filled in, to avoid overstating the solar credit. Published: ${published}.`,
    );
  }
  for (const { entry, name } of retailer) {
    for (const note of endDateNotes(entry, `The feed-in rate "${name}"`)) notes.add(note);
  }
  return { rateCentsPerKwh: lowest, notes: [...notes], notImported: [...notImported] };
}

/** What each percentage method discounts. The Solar Credit is never included (ADR-0007). */
const PERCENT_METHOD_COMPONENTS: ReadonlyMap<unknown, readonly DiscountComponent[]> = new Map<
  string,
  DiscountComponent[]
>([
  ['percentOfBill', ['usage', 'supply']],
  ['percentOfUse', ['usage']],
]);

/**
 * `type` alone decides the kind, not `category`: a retailer may publish direct debit as
 * conditional, and following `type` never overstates the guaranteed total (ADR-0018).
 */
const DISCOUNT_KIND_BY_TYPE: ReadonlyMap<unknown, DiscountKind> = new Map<string, DiscountKind>([
  ['GUARANTEED', 'guaranteed'],
  ['CONDITIONAL', 'conditional'],
]);

const DISCOUNT_CONDITIONS: ReadonlyMap<unknown, string> = new Map([
  ['PAY_ON_TIME', 'pay on time'],
  ['DIRECT_DEBIT', 'pay by direct debit'],
]);

/**
 * A RateString is a fraction ("0.10" is 10%). Null unless it is above 0 and below 1: a 100%
 * discount is far more likely to be 1% written wrongly, and would make the plan look free.
 */
function parsePercent(value: unknown): number | null {
  const rate = parseAmount(value);
  if (rate === null || rate === 0 || rate >= 1) return null;
  return Number((rate * 100).toPrecision(12)); // strips float noise: 0.07 * 100 is 7
}

/** Why Quokka cannot apply a discount that is not a percentage of the bill or of usage. */
function unsupportedMethodReason(entry: Rec): string {
  if (entry.methodUType === 'fixedAmount') {
    const block = isRecord(entry.fixedAmount) ? entry.fixedAmount : {};
    const amount = parseAmount(block.amount) === null ? '' : ` of $${String(block.amount)}`;
    return `a fixed amount${amount}, which Quokka cannot apply`;
  }
  if (entry.methodUType === 'percentOverThreshold') {
    const block = isRecord(entry.percentOverThreshold) ? entry.percentOverThreshold : {};
    const percent = parsePercent(block.rate);
    const rate = percent === null ? 'a percentage' : `${percent}%`;
    const threshold =
      parseAmount(block.usageAmount) === null ? '' : ` of ${String(block.usageAmount)}`;
    return `${rate} above a usage threshold${threshold}, which Quokka cannot apply`;
  }
  return 'calculation method not recognised';
}

function conditionalDiscountNote(entry: Rec, name: string, percent: number): string {
  const condition = DISCOUNT_CONDITIONS.get(entry.category);
  const description = typeof entry.description === 'string' ? entry.description.trim() : '';
  const details = [
    ...(condition ? [`The condition is: ${condition}.`] : []),
    // The closing full stop keeps a description that lacks one from running into the next sentence.
    ...(description
      ? [`The plan says: "${description}"${/[.!?]$/.test(description) ? '' : '.'}`]
      : []),
  ];
  if (details.length === 0) {
    details.push(
      "The plan does not say what the condition is. Check the retailer's plan documents.",
    );
  }
  return [
    `The discount "${name}" (${percent}%) is conditional, so it counts only in the best-case total.`,
    ...details,
    'If you will not qualify, remove it.',
  ].join(' ');
}

interface DiscountMapResult {
  discounts: Discount[];
  notes: string[];
  notImported: string[];
}

/**
 * Percentage discounts become Discounts (#78). Each one Quokka cannot use is listed by name,
 * including repeats of a name, so none disappears.
 */
function mapDiscounts(value: unknown): DiscountMapResult {
  const discounts: Discount[] = [];
  const notes = new Set<string>();
  const refused: string[] = [];
  const other = new Set<string>();

  for (const [index, entry] of entryList(value).entries()) {
    const name = entryName(entry, `Discount ${index + 1}`);
    const refuse = (reason: string) => refused.push(`Discount "${name}" (${reason})`);

    if (!isRecord(entry)) {
      refuse('could not be read');
      continue;
    }
    const components = PERCENT_METHOD_COMPONENTS.get(entry.methodUType);
    if (!components) {
      refuse(unsupportedMethodReason(entry));
      continue;
    }
    const kind = DISCOUNT_KIND_BY_TYPE.get(entry.type);
    if (!kind) {
      refuse('Quokka cannot tell whether it always applies');
      continue;
    }
    const method = String(entry.methodUType);
    const block = entry[method];
    const percent = isRecord(block) ? parsePercent(block.rate) : null;
    if (percent === null) {
      refuse('the rate could not be read');
      continue;
    }

    discounts.push({
      id: crypto.randomUUID(),
      label: name,
      kind,
      percent,
      components: [...components],
    });
    if (kind === 'conditional') notes.add(conditionalDiscountNote(entry, name, percent));
    for (const note of endDateNotes(entry, `The discount "${name}"`)) notes.add(note);
    for (const detail of [
      ...otherDetails(entry, new Set([...KNOWN_DISCOUNT_KEYS, method]), 'discount'),
      ...otherDetails(block, KNOWN_PERCENT_DISCOUNT_KEYS, 'discount rate'),
    ]) {
      other.add(detail);
    }
  }

  return { discounts, notes: [...notes], notImported: [...refused, ...other] };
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
  const discounts = mapDiscounts(contract.discounts);
  const notes = [...controlledLoad.notes, ...feedIn.notes, ...discounts.notes];
  const notImported: string[] = [
    ...controlledLoad.notImported,
    ...feedIn.notImported,
    ...discounts.notImported,
  ];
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
      controlledLoadCentsPerDay: controlledLoad.supplyCentsPerDay,
    },
    controlledLoad: {
      rateCentsPerKwh: controlledLoad.rateCentsPerKwh,
    },
    feedInRateCentsPerKwh: feedIn.rateCentsPerKwh,
    discounts: discounts.discounts,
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
