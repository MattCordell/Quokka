/**
 * Maps a CDR Get Generic Plan Detail response to a Quokka Plan (ADR-0018). Framework-agnostic
 * (ADR-0013): no Svelte or DOM imports. Phase 2a scope: electricity plans with one whole-year
 * tariff period become a FlatPlan (single rate) or a TouPlan (time of use); everything else is
 * either refused with every reason Quokka can name, or flagged as "not imported" (#81). Nothing
 * is silently dropped.
 *
 * Band Coverage of usage rates is deliberately not judged here. A TouPlan with a Gap or Overlap
 * is still returned, so the editor can show the named errors and block saving (analyzeCoverage).
 * Feed-in has no editor for its hours, so a gap there is judged here (ADR-0019).
 */
import {
  FULL_DAY,
  analyzeCoverage,
  normalizeInclusiveWindow,
  type CoverageBand,
  type CoverageIssue,
} from '../plan/coverage';
import {
  TOU_DAYS,
  type Discount,
  type DiscountComponent,
  type DiscountKind,
  type FlatPlan,
  type Plan,
  type TouBand,
  type TouDay,
  type TouPlan,
} from '../plan/types';
import { namesOtherNetworksOnly } from './distributors';
import { knownKeys } from './fields';
import {
  capSuffix,
  flag,
  listInWords,
  networkNames,
  otherDetails,
  textList,
  uniqueFlags,
  type ImportFlag,
} from './flags';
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
import {
  availabilityFlags,
  contractItemFlags,
  controlledLoadPrices,
  demandFlags,
  feedInPrices,
  generalUnitPriceFlags,
  meteringFlags,
  termFlags,
} from './items';
import {
  OPEN_END_DATE,
  entryList,
  entryName,
  isPresent,
  isRecord,
  parseAmount,
  readableText,
  type Rec,
} from './values';

export type MapFailureKind = 'unsupported' | 'unexpected';

/** A plan that Quokka understands but cannot represent, with everything the user should check. */
export interface MapRefusal {
  ok: false;
  kind: 'unsupported';
  message: string;
  /** The plan's display name; empty when it has none. */
  planName: string;
  /** Why the plan cannot be imported. */
  reasons: ImportFlag[];
  /** The plan's other features that Quokka cannot represent. */
  notImported: ImportFlag[];
}

export type MapResult =
  | {
      ok: true;
      plan: Plan;
      notImported: ImportFlag[];
      /** Changes the mapper made to what the CDR said, such as inclusive ends normalised. */
      adjustments: string[];
      /** Choices the mapper made that the user should check before saving. */
      notes: string[];
    }
  | MapRefusal
  | { ok: false; kind: 'unexpected'; message: string };

type Failure = { ok: false; kind: 'unexpected'; message: string };

function fail(message: string): Failure {
  return { ok: false, kind: 'unexpected', message };
}

const CONTRACT = 'electricityContract';
const PERIOD = `${CONTRACT}.tariffPeriod[]`;
const TOU_RATE = `${PERIOD}.timeOfUseRates[]`;
const CONTROLLED_LOAD = `${CONTRACT}.controlledLoad[]`;
const FEED_IN = `${CONTRACT}.solarFeedInTariff[]`;
const DISCOUNT = `${CONTRACT}.discounts[]`;

// The keys read or flagged at each level. knownKeys adds the descriptive ones (fields.ts), and
// anything else is flagged as "other", at every level the mapper reads, not only at the top.
const KNOWN_PLAN_KEYS = knownKeys('', [
  'planId',
  'displayName',
  'brandName',
  'fuelType',
  'customerType',
  'effectiveTo',
  'geography',
  'meteringCharges',
  'gasContract',
  CONTRACT,
]);
const KNOWN_CONTRACT_KEYS = knownKeys(CONTRACT, [
  'pricingModel',
  'tariffPeriod',
  'controlledLoad',
  'solarFeedInTariff',
  'discounts',
  'incentives',
  'fees',
  'greenPowerCharges',
  'intrinsicGreenPower',
  'eligibility',
  'additionalFeeInformation',
  'isFixed',
  'variation',
  'termType',
  'benefitPeriod',
  'onExpiryDescription',
  'meterTypes',
]);
const PERIOD_KEYS = [
  'startDate',
  'endDate',
  'rateBlockUType',
  'dailySupplyChargeType',
  'dailySupplyCharge',
  'bandedDailySupplyCharges',
  'demandCharges',
];
// The rate block a branch reads is known; the other branch's block, if present, is not.
const KNOWN_PERIOD_KEYS = knownKeys(PERIOD, PERIOD_KEYS);
const KNOWN_FLAT_PERIOD_KEYS = knownKeys(PERIOD, [...PERIOD_KEYS, 'singleRate']);
const KNOWN_TOU_PERIOD_KEYS = knownKeys(PERIOD, [...PERIOD_KEYS, 'timeOfUseRates']);
const KNOWN_SINGLE_RATE_KEYS = knownKeys(`${PERIOD}.singleRate`, ['rates', 'generalUnitPrice']);
const KNOWN_RATE_KEYS = knownKeys(`${PERIOD}.singleRate.rates[]`, [
  'unitPrice',
  'measureUnit',
  'volume',
]);
const KNOWN_TOU_RATE_KEYS = knownKeys(TOU_RATE, ['displayName', 'rates', 'timeOfUse']);
const KNOWN_TIME_WINDOW_KEYS = knownKeys(`${TOU_RATE}.timeOfUse[]`, [
  'days',
  'startTime',
  'endTime',
]);
const KNOWN_CONTROLLED_LOAD_KEYS = knownKeys(CONTROLLED_LOAD, [
  'displayName',
  'rateBlockUType',
  'endDate',
  'singleRate',
]);
const KNOWN_CONTROLLED_LOAD_SINGLE_RATE_KEYS = knownKeys(`${CONTROLLED_LOAD}.singleRate`, [
  'dailySupplyCharge',
  'rates',
]);
const FEED_IN_KEYS = ['displayName', 'endDate', 'payerType', 'tariffUType'];
const KNOWN_SINGLE_TARIFF_KEYS = knownKeys(`${FEED_IN}.singleTariff`, ['rates']);
// The times are not imported. They group steps and show whether any hour has no rate (ADR-0019).
const KNOWN_TIME_VARYING_KEYS = knownKeys(`${FEED_IN}.timeVaryingTariffs[]`, [
  'displayName',
  'rates',
  'timeVariations',
]);
const KNOWN_TIME_VARIATION_KEYS = knownKeys(`${FEED_IN}.timeVaryingTariffs[].timeVariations[]`, [
  'days',
  'startTime',
  'endTime',
]);
// The block for the discount's own method is known; another method's block is not.
const DISCOUNT_KEYS = ['displayName', 'description', 'type', 'category', 'endDate', 'methodUType'];
const KNOWN_PERCENT_DISCOUNT_KEYS = knownKeys(`${DISCOUNT}.percentOfBill`, ['rate']);
const COVERAGE_INTERVAL_MINUTES = 30;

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

/** The weekdays a CDR time window lists, or null if Quokka does not understand its days. */
function parseCdrDays(value: unknown): TouDay[] | null {
  const understood = (d: unknown) =>
    (TOU_DAYS as readonly unknown[]).includes(d) || d === PUBLIC_HOLIDAYS;
  if (!Array.isArray(value) || value.length === 0 || !value.every(understood)) return null;
  return TOU_DAYS.filter((d) => value.includes(d));
}

/**
 * CDR publishes the last minute covered ('20:59'); Quokka stores exclusive ends (ADR-0001).
 * An end already on a grid mark is left alone, unless it equals the start: a retailer does not
 * publish a rate that never applies, so that means all day (ADR-0018).
 */
function storedWindow(startTime: string, endTime: string) {
  return startTime === endTime
    ? { ...FULL_DAY, fullDay: true }
    : normalizeInclusiveWindow(startTime, endTime, COVERAGE_INTERVAL_MINUTES);
}

type TouMapResult = { ok: true; bands: TouBand[]; adjustments: string[] } | Failure;

function bandLabel(entry: Rec, index: number): string {
  return entryName(entry, (typeof entry.type === 'string' && entry.type) || `Band ${index + 1}`);
}

function mapTouBands(period: Rec): TouMapResult {
  const entries = period.timeOfUseRates;
  if (!Array.isArray(entries) || entries.length === 0 || !entries.every(isRecord)) {
    return fail('The response did not contain usage rates.');
  }

  const bands: TouBand[] = [];
  const adjustments = new Set<string>();

  for (const [index, entry] of (entries as Rec[]).entries()) {
    const label = bandLabel(entry, index);

    const rates = entry.rates;
    if (!Array.isArray(rates) || rates.length === 0 || !rates.every(isRecord)) {
      return fail(`The usage rate for "${label}" was missing.`);
    }
    // One price per band: periodReasons has already refused stepped rates.
    const rate = rates[0] as Rec;
    if (isPresent(rate.measureUnit) && rate.measureUnit !== 'KWH') {
      return fail(`The usage rate for "${label}" is not priced per kWh.`);
    }
    const unitPrice = parseAmount(rate.unitPrice);
    if (unitPrice === null) {
      return fail(`The usage rate for "${label}" was missing or not a number.`);
    }
    const rateCentsPerKwh = dollarsToInclusiveCents(FIELD_TOU_UNIT_PRICE, unitPrice);

    const windows = entry.timeOfUse;
    if (!Array.isArray(windows) || windows.length === 0 || !windows.every(isRecord)) {
      return fail(`The "${label}" rate had no time windows.`);
    }

    for (const window of windows as Rec[]) {
      const days = parseCdrDays(window.days);
      if (days === null) {
        return fail(`A time window for "${label}" had days Quokka does not understand.`);
      }
      if (days.length === 0) continue; // a public-holiday-only window has no weekday to place

      // CDS 1.36.0 marks startTime and endTime required, so a missing one is a malformed
      // response, not "all day". Refuse rather than assume.
      const startTime = parseCdrTime(window.startTime, false);
      const endTime = parseCdrTime(window.endTime, true);
      if (startTime === null || endTime === null) {
        return fail(`A time window for "${label}" had a start or end time Quokka could not read.`);
      }
      const stored = storedWindow(startTime, endTime);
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

  if (bands.length === 0) return fail('The response did not contain any usable time windows.');
  return { ok: true, bands, adjustments: [...adjustments] };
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

/** These dates say how long a price is valid; they are not seasons, so nothing is refused. */
function endDateNotes(entry: Rec, what: string): string[] {
  const { endDate } = entry;
  if (!isPresent(endDate) || endDate === OPEN_END_DATE) return [];
  const date = readableText(endDate);
  const ending = date
    ? `is published as ending on ${date}`
    : 'has an end date that could not be read';
  return [`${what} ${ending}. Check that it is still current.`];
}

interface ControlledLoadMapResult {
  rateCentsPerKwh: number;
  supplyCentsPerDay: number;
  /** The rate of each controlled load Quokka could use, in published order. */
  usedRatesCentsPerKwh: number[];
  notes: string[];
  notImported: ImportFlag[];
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
  const notImported: ImportFlag[] = [];

  for (const [index, entry] of entries.entries()) {
    const name = entryName(entry, `Controlled load ${index + 1}`);
    const refuse = (why: string) =>
      notImported.push(
        flag('controlled-load', {
          what: 'Controlled load',
          name,
          details: controlledLoadPrices(entry),
          why,
        }),
      );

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
    notImported.push(
      ...otherDetails(entry, KNOWN_CONTROLLED_LOAD_KEYS, 'controlled load'),
      ...otherDetails(
        singleRate,
        KNOWN_CONTROLLED_LOAD_SINGLE_RATE_KEYS,
        'controlled load single rate',
      ),
      ...otherDetails(price.rate, KNOWN_RATE_KEYS, 'controlled load rate'),
    );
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
      notImported: uniqueFlags(notImported),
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
    notImported: uniqueFlags(notImported),
  };
}

interface FeedInMapResult {
  rateCentsPerKwh: number;
  notes: string[];
  notImported: ImportFlag[];
  /** The plan lists a feed-in tariff, but Quokka filled in none. */
  leftAtZero: boolean;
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
   * that cover the same hours. A window whose hours Quokka cannot read is its own key.
   */
  stepsKey: string | Rec;
  timeVarying: boolean;
  /**
   * When a time-varying list applies, or null if Quokka cannot tell. A single tariff has none:
   * it always applies.
   */
  hours?: CoverageBand[] | null;
  rates: FeedInRate[];
}

type FeedInEntryResult =
  | { ok: true; lists: FeedInPriceList[]; otherDetails: ImportFlag[] }
  | { ok: false; reason: string };

function readFeedInRates(
  value: unknown,
  field: string,
  other: ImportFlag[],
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

/**
 * The hours of one time-varying feed-in rate, or null if Quokka cannot tell. CDS 1.36.0 requires
 * `days` but, unlike for usage rates, makes both times optional: an absent one means the start or
 * the end of the day. A public-holiday-only window is readable and covers no weekday.
 */
function readFeedInHours(timeVariations: unknown): CoverageBand[] | null {
  const variations = entryList(timeVariations);
  if (variations.length === 0) return null;
  const hours: CoverageBand[] = [];
  for (const variation of variations) {
    if (!isRecord(variation)) return null;
    const { startTime, endTime } = variation;
    const days = parseCdrDays(variation.days);
    const start = isPresent(startTime) ? parseCdrTime(startTime, false) : FULL_DAY.startTime;
    const end = isPresent(endTime) ? parseCdrTime(endTime, true) : FULL_DAY.endTime;
    if (days === null || start === null || end === null) return null;
    const stored = storedWindow(start, end);
    hours.push({ label: '', startTime: stored.startTime, endTime: stored.endTime, days });
  }
  return hours;
}

/**
 * The same key for any times that cover the same hours of the week, made from the hours they leave
 * out. Times for public holidays only cover no weekday, so they are compared as if they applied
 * every day, and are kept apart from weekday times.
 */
function hoursKey(hours: CoverageBand[]): string {
  const holidaysOnly = hours.every((h) => h.days.length === 0);
  const compared = holidaysOnly ? hours.map((h) => ({ ...h, days: [...TOU_DAYS] })) : hours;
  return JSON.stringify({ holidaysOnly, gaps: analyzeCoverage(compared, 1).gaps });
}

function readFeedInEntry(entry: Rec, name: string): FeedInEntryResult {
  const notRecognised: FeedInEntryResult = { ok: false, reason: 'rate structure not recognised' };
  const lists: FeedInPriceList[] = [];
  const other: ImportFlag[] = [];
  const known = (block: string) => knownKeys(FEED_IN, [...FEED_IN_KEYS, block]);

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
      for (const variation of entryList(window.timeVariations)) {
        other.push(
          ...otherDetails(variation, KNOWN_TIME_VARIATION_KEYS, 'solar feed-in time window'),
        );
      }
      const read = readFeedInRates(window.rates, FIELD_FEED_IN_TIME_VARYING_UNIT_PRICE, other);
      if (!read.ok) return read;
      const windowName = entryName(window, readableText(window.type) || `window ${index + 1}`);
      const hours = readFeedInHours(window.timeVariations);
      lists.push({
        name: `${name} (${windowName})`,
        stepsKey: hours ? hoursKey(hours) : window,
        timeVarying: true,
        hours,
        rates: read.rates,
      });
    }
  } else {
    return notRecognised;
  }
  return { ok: true, lists, otherDetails: other };
}

/**
 * Why the price above a volume cap is unknown, or null if every price has an uncapped step. Units
 * above a cap have no published price, so steps that are all capped leave the lowest rate unknown.
 * A stepped feed-in is published as one tariff per step, so steps are gathered across tariffs: all
 * the single tariffs, or the time-varying ones that cover the same hours.
 */
function unpricedUnitsReason(lists: FeedInPriceList[]): string | null {
  const steps = new Map<string | Rec, FeedInRate[]>();
  for (const list of lists) {
    steps.set(list.stepsKey, [...(steps.get(list.stepsKey) ?? []), ...list.rates]);
  }
  const capped = [...steps].filter(([, rates]) => rates.every((r) => isPresent(r.volume)));
  if (capped.length === 0) return null;
  // A window with unread hours is its own key, so it and its partner cannot find each other. Either
  // one may be the unread one. Single tariffs need no hours to be gathered.
  const unread =
    capped.some(([key]) => typeof key !== 'string') ||
    (capped.some(([key]) => key !== 'single') &&
      lists.some((list) => list.hours === null && list.rates.some((r) => !isPresent(r.volume))));
  const why = unread ? 'Quokka could not read when some rates apply' : 'only capped rates';
  return `${why}, so the price above the cap is unknown`;
}

const DAY_NAMES: Record<TouDay, string> = {
  MON: 'Monday',
  TUE: 'Tuesday',
  WED: 'Wednesday',
  THU: 'Thursday',
  FRI: 'Friday',
  SAT: 'Saturday',
  SUN: 'Sunday',
};

/** Days in week order, with a run of three or more written as "Monday to Friday". */
function describeDays(days: TouDay[]): string {
  if (days.length === TOU_DAYS.length) return 'every day';
  const runs: TouDay[][] = [];
  for (const day of days) {
    const run = runs.at(-1);
    if (run && TOU_DAYS.indexOf(day) === TOU_DAYS.indexOf(run[run.length - 1]) + 1) run.push(day);
    else runs.push([day]);
  }
  return listInWords(
    runs.flatMap((run) =>
      run.length < 3
        ? run.map((d) => DAY_NAMES[d])
        : [`${DAY_NAMES[run[0]]} to ${DAY_NAMES[run[run.length - 1]]}`],
    ),
  );
}

/** The gaps in the week, naming together the days that share the same uncovered times. */
function describeGaps(gaps: CoverageIssue[]): string {
  const timesByDay = new Map<TouDay, string[]>();
  for (const { day, range } of gaps) {
    timesByDay.set(day, [...(timesByDay.get(day) ?? []), range]);
  }
  const daysByTimes = new Map<string, TouDay[]>();
  for (const [day, ranges] of timesByDay) {
    const times = ranges.join() === '00:00-24:00' ? 'all day' : listInWords(ranges);
    daysByTimes.set(times, [...(daysByTimes.get(times) ?? []), day]);
  }
  return [...daysByTimes].map(([times, days]) => `${times} ${describeDays(days)}`).join('; ');
}

/**
 * Why Quokka cannot rely on there being a retailer feed-in rate at every hour, or null if it can.
 * One unreadable time is enough, even if the readable ones cover the week (ADR-0019). Overlaps are
 * normal here: stepped and time-varying rates share hours. The grid is one minute, because a
 * feed-in time need not fall on the half hour and nothing is priced from these hours.
 */
function feedInGap(lists: FeedInPriceList[]): string | null {
  // A single tariff applies at every hour.
  if (lists.some((list) => !list.timeVarying)) return null;
  if (lists.some((list) => !list.hours)) {
    return "Quokka could not read when this plan's feed-in rates apply. Some hours may have none";
  }
  const { gaps } = analyzeCoverage(
    lists.flatMap((list) => list.hours ?? []),
    1,
  );
  if (gaps.length === 0) return null;
  return `This plan publishes no feed-in rate at these times: ${describeGaps(gaps)}. Export then may earn nothing`;
}

/**
 * The retailer's feed-in rate. Where there is more than one rate (stepped or time-varying) the
 * lowest is used, so the solar credit is never overstated (ADR-0019). An hour with no published
 * rate counts as 0 c. If any rate is unreadable the lowest is unknown, so the rate stays 0. A
 * government scheme is paid separately and does not block the retailer's rate.
 */
function mapFeedIn(value: unknown): FeedInMapResult {
  const entries = entryList(value);
  const retailer: { entry: Rec; name: string }[] = [];
  const notImported: ImportFlag[] = [];
  const feedInFlag = (entry: unknown, name: string, why: string, what = 'Solar feed-in tariff') =>
    notImported.push(flag('feed-in', { what, name, details: feedInPrices(entry), why }));

  for (const [index, entry] of entries.entries()) {
    const name = entryName(entry, `Feed-in ${index + 1}`);
    if (!isRecord(entry)) {
      feedInFlag(entry, name, 'could not be read');
    } else if (entry.payerType === 'RETAILER') {
      retailer.push({ entry, name });
    } else if (entry.payerType === 'GOVERNMENT') {
      feedInFlag(entry, name, 'not added to the feed-in rate', 'Government solar feed-in tariff');
    } else {
      feedInFlag(entry, name, 'payer not recognised');
    }
  }

  const none = (): FeedInMapResult => ({
    rateCentsPerKwh: 0,
    notes: [],
    notImported: uniqueFlags(notImported),
    leftAtZero: entries.length > 0,
  });
  if (retailer.length === 0) return none();

  const lists: FeedInPriceList[] = [];
  const other: ImportFlag[] = [];
  let unreadable = false;
  for (const { entry, name } of retailer) {
    const read = readFeedInEntry(entry, name);
    if (read.ok) {
      lists.push(...read.lists);
      other.push(...read.otherDetails);
    } else {
      feedInFlag(entry, name, read.reason);
      unreadable = true;
    }
  }
  if (unreadable) return none();
  const unpriced = unpricedUnitsReason(lists);
  if (unpriced !== null) {
    const names = lists.map((l) => `"${l.name}"`).join(', ');
    notImported.push(
      flag('feed-in', {
        what: `Solar feed-in tariff ${names}`,
        details: retailer.flatMap(({ entry }) => feedInPrices(entry)),
        why: unpriced,
      }),
    );
    return none();
  }

  notImported.push(...other);
  const rates = lists.flatMap((list) => list.rates.map((rate) => ({ ...rate, list })));
  const lowest = Math.min(...rates.map((r) => r.cents));
  // A gap cannot lower a rate that is already 0.
  const gap = lowest > 0 ? feedInGap(lists) : null;
  const notes = new Set<string>();
  if (rates.length > 1 || rates[0].list.timeVarying) {
    const published = rates
      .map((r) => {
        return `"${r.list.name}" ${r.cents} c/kWh${capSuffix(r.volume, 'kWh')}`;
      })
      .join('; ');
    const chosen =
      gap === null
        ? `This plan's feed-in is stepped or time-varying, so the lowest published rate (${lowest} c/kWh) was filled in`
        : `${gap}, so 0 c/kWh was filled in`;
    notes.add(`${chosen}, to avoid overstating the solar credit. Published: ${published}.`);
  }
  for (const { entry, name } of retailer) {
    for (const note of endDateNotes(entry, `The feed-in rate "${name}"`)) notes.add(note);
  }
  return {
    rateCentsPerKwh: gap === null ? lowest : 0,
    notes: [...notes],
    notImported: uniqueFlags(notImported),
    leftAtZero: false,
  };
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

/** The condition and description a discount publishes, as sentences. */
function discountDetails(entry: Rec): string[] {
  const condition = DISCOUNT_CONDITIONS.get(entry.category);
  const description = typeof entry.description === 'string' ? entry.description.trim() : '';
  return [
    ...(condition ? [`The condition is: ${condition}.`] : []),
    // The closing full stop keeps a description that lacks one from running into the next sentence.
    ...(description
      ? [`The plan says: "${description}"${/[.!?]$/.test(description) ? '' : '.'}`]
      : []),
  ];
}

/** Null when a guaranteed discount publishes nothing that could limit it. */
function guaranteedDiscountNote(entry: Rec, name: string, percent: number): string | null {
  const details = discountDetails(entry);
  if (details.length === 0) return null;
  return [
    `The discount "${name}" (${percent}%) is published as guaranteed, so it counts in every total.`,
    ...details,
    'If it is limited or has a condition you will not meet, change or remove it.',
  ].join(' ');
}

function conditionalDiscountNote(entry: Rec, name: string, percent: number): string {
  const details = discountDetails(entry);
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
  notImported: ImportFlag[];
}

/**
 * Percentage discounts become Discounts (#78). Each one Quokka cannot use is listed by name,
 * including repeats of a name, so none disappears.
 */
function mapDiscounts(value: unknown): DiscountMapResult {
  const discounts: Discount[] = [];
  const notes = new Set<string>();
  const refused: ImportFlag[] = [];
  const other: ImportFlag[] = [];

  for (const [index, entry] of entryList(value).entries()) {
    const name = entryName(entry, `Discount ${index + 1}`);
    const refuse = (why: string, amount = '') =>
      refused.push(flag('discount', { what: 'Discount', name, details: [amount], why }));

    if (!isRecord(entry)) {
      refuse('could not be read');
      continue;
    }
    const components = PERCENT_METHOD_COMPONENTS.get(entry.methodUType);
    if (!components) {
      refuse(unsupportedMethodReason(entry));
      continue;
    }
    const method = String(entry.methodUType);
    const block = entry[method];
    const percent = isRecord(block) ? parsePercent(block.rate) : null;
    const kind = DISCOUNT_KIND_BY_TYPE.get(entry.type);
    if (!kind) {
      refuse('Quokka cannot tell whether it always applies', percent === null ? '' : `${percent}%`);
      continue;
    }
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
    const note =
      kind === 'conditional'
        ? conditionalDiscountNote(entry, name, percent)
        : guaranteedDiscountNote(entry, name, percent);
    if (note) notes.add(note);
    for (const note of endDateNotes(entry, `The discount "${name}"`)) notes.add(note);
    other.push(
      ...otherDetails(entry, knownKeys(DISCOUNT, [...DISCOUNT_KEYS, method]), 'discount'),
      ...otherDetails(block, KNOWN_PERCENT_DISCOUNT_KEYS, 'discount rate'),
    );
  }

  return { discounts, notes: [...notes], notImported: [...refused, ...uniqueFlags(other)] };
}

const isTouModel = (model: unknown) => model === 'TIME_OF_USE' || model === 'TIME_OF_USE_CONT_LOAD';
const isSingleModel = (model: unknown) =>
  model === 'SINGLE_RATE' || model === 'SINGLE_RATE_CONT_LOAD';

/** The names of the usage rate blocks in a period that are stepped. */
function steppedRates(period: Rec): string[] {
  const fallback = entryName(period, 'Usage');
  let blocks: { name: string; block: unknown }[] = [];
  if (period.rateBlockUType === 'singleRate') {
    blocks = [{ name: entryName(period.singleRate, fallback), block: period.singleRate }];
  } else if (period.rateBlockUType === 'timeOfUseRates') {
    blocks = entryList(period.timeOfUseRates).map((entry, index) => ({
      name: isRecord(entry) ? bandLabel(entry, index) : fallback,
      block: entry,
    }));
  }
  return blocks
    .filter(({ block }) => {
      const rates = isRecord(block) ? entryList(block.rates) : [];
      return rates.length > 1 || rates.some((r) => isRecord(r) && isPresent(r.volume));
    })
    .map(({ name }) => name);
}

/** Why one usage tariff period cannot be imported. */
function periodReasons(period: Rec): ImportFlag[] {
  const reasons: ImportFlag[] = [];
  const { rateBlockUType } = period;
  if (rateBlockUType !== 'singleRate' && rateBlockUType !== 'timeOfUseRates') {
    const structure = readableText(rateBlockUType);
    reasons.push(
      flag('tariff', {
        what: 'Tariff period',
        name: entryName(period, 'Usage'),
        why: structure
          ? `the rate structure "${structure}" is not supported`
          : 'its rate structure could not be read',
      }),
    );
  }
  if (period.dailySupplyChargeType === 'BAND') {
    reasons.push(
      flag('banded-supply', {
        what: 'Banded daily supply charge',
        why: 'the supply charge changes with usage, and Quokka holds one charge per day',
      }),
    );
  }
  for (const name of steppedRates(period)) {
    reasons.push(
      flag('stepped', {
        what: 'Usage rates',
        name,
        why: 'stepped rates: the price changes with the amount used, which Quokka cannot price',
      }),
    );
  }
  return reasons;
}

/**
 * Refuses a plan that names its distributors, none of them Energex or Ergon (#101). The CDS say a
 * plan with no geography is not limited by area, and one whose distributor cannot be read is
 * flagged, not refused.
 */
function areaReasons(geography: unknown): ImportFlag[] {
  const listed = isRecord(geography) ? geography.distributors : undefined;
  if (!namesOtherNetworksOnly(listed)) return [];
  return [
    flag('availability', {
      what: 'Plan area',
      details: [networkNames(textList(listed))],
      // Not "outside Queensland": some Essential Energy plans are also sold to Queensland homes.
      why: 'Quokka compares Queensland plans on the Energex and Ergon networks only',
    }),
  ];
}

/**
 * Every reason Quokka can name for not importing a plan, not only the first. The CDS allow a
 * tariff period of its own for demand charges, so those are told apart from seasonal periods.
 */
function refusalReasons(contract: Rec, periods: readonly Rec[]): ImportFlag[] {
  const reasons: ImportFlag[] = [];
  const { pricingModel } = contract;
  if (!isTouModel(pricingModel) && !isSingleModel(pricingModel)) {
    reasons.push(
      flag('tariff', {
        what: 'Pricing model',
        name: readableText(pricingModel),
        why: 'this pricing model is not supported, for example flexible or quota pricing',
      }),
    );
  }

  const isDemand = (period: Rec) => period.rateBlockUType === 'demandCharges';
  for (const period of periods.filter(isDemand)) {
    reasons.push(
      flag('demand', {
        what: 'Demand tariff period',
        name: entryName(period, 'Demand'),
        why: 'Quokka cannot price demand charges',
      }),
    );
  }

  const usage = periods.filter((period) => !isDemand(period));
  if (usage.length > 1) {
    reasons.push(
      flag('seasonal', {
        what: usage.every(coversWholeYear) ? 'Several tariff periods' : 'Seasonal rates',
        details: [usage.map((p) => `"${entryName(p, 'unnamed')}"`).join(' and ')],
        why: 'the plan has more than one tariff period, and Quokka prices one set of rates all year',
      }),
    );
  } else if (usage.length === 1 && !coversWholeYear(usage[0])) {
    reasons.push(
      flag('seasonal', {
        what: 'Part-year rates',
        name: entryName(usage[0], 'Usage'),
        why: 'seasonal: they apply to part of the year only',
      }),
    );
  }
  return uniqueFlags([...reasons, ...usage.flatMap(periodReasons)]);
}

function singleRateFlags(singleRate: unknown): ImportFlag[] {
  if (!isRecord(singleRate)) return [];
  return [
    ...otherDetails(singleRate, KNOWN_SINGLE_RATE_KEYS, 'single rate'),
    ...uniqueFlags(
      entryList(singleRate.rates).flatMap((r) => otherDetails(r, KNOWN_RATE_KEYS, 'rate')),
    ),
    ...generalUnitPriceFlags(singleRate.generalUnitPrice),
  ];
}

function touRateFlags(value: unknown): ImportFlag[] {
  const flags: ImportFlag[] = [];
  for (const [index, entry] of entryList(value).entries()) {
    if (!isRecord(entry)) continue; // mapTouBands rejects the response
    flags.push(...otherDetails(entry, KNOWN_TOU_RATE_KEYS, 'time-of-use rate'));
    for (const rate of entryList(entry.rates)) {
      flags.push(...otherDetails(rate, KNOWN_RATE_KEYS, 'rate'));
    }
    for (const window of entryList(entry.timeOfUse)) {
      flags.push(...otherDetails(window, KNOWN_TIME_WINDOW_KEYS, 'time window'));
      if (isRecord(window) && Array.isArray(window.days) && window.days.includes(PUBLIC_HOLIDAYS)) {
        flags.push(
          flag('public-holiday', {
            what: 'Public holiday rates',
            name: bandLabel(entry, index),
            why: 'the band lists PUBLIC_HOLIDAYS; Quokka prices a public holiday as the day of the week it falls on',
          }),
        );
      }
    }
  }
  return uniqueFlags(flags);
}

/** What one tariff period carries that Quokka cannot represent. */
function periodFlags(period: Rec): ImportFlag[] {
  const isSingle = period.rateBlockUType === 'singleRate';
  const isTou = period.rateBlockUType === 'timeOfUseRates';
  const known = isSingle
    ? KNOWN_FLAT_PERIOD_KEYS
    : isTou
      ? KNOWN_TOU_PERIOD_KEYS
      : KNOWN_PERIOD_KEYS;
  const unusedBands =
    period.dailySupplyChargeType !== 'BAND' && isPresent(period.bandedDailySupplyCharges);
  return [
    ...(unusedBands
      ? [
          flag('banded-supply', {
            what: 'Banded daily supply charge',
            why: 'only the single daily supply charge is used',
          }),
        ]
      : []),
    ...otherDetails(period, known, 'tariff period'),
    ...demandFlags(period.demandCharges),
    ...(isSingle ? singleRateFlags(period.singleRate) : []),
    ...(isTou ? touRateFlags(period.timeOfUseRates) : []),
  ];
}

/** What the plan and its contract carry that Quokka cannot represent. */
function planFlags(data: Rec, contract: Rec): ImportFlag[] {
  const dualFuel = isPresent(data.gasContract) || data.fuelType === 'DUAL';
  return [
    ...contractItemFlags(contract),
    ...meteringFlags(data.meteringCharges),
    ...termFlags(contract),
    ...availabilityFlags(data, contract),
    ...(dualFuel
      ? [flag('availability', { what: 'Gas contract', why: 'this is a dual-fuel plan' })]
      : []),
    ...otherDetails(contract, KNOWN_CONTRACT_KEYS, 'contract'),
    ...otherDetails(data, KNOWN_PLAN_KEYS, 'plan'),
    // The links are not listed, but a field added beside them must not vanish.
    ...otherDetails(
      data.additionalInformation,
      knownKeys('additionalInformation', []),
      'additional information',
    ),
  ];
}

const CHECK_DOCUMENTS = "Check the retailer's plan documents.";

function refuse(planName: string, reasons: ImportFlag[], notImported: ImportFlag[]): MapRefusal {
  const message = `${reasons.map((r) => `${r.text}.`).join(' ')} ${CHECK_DOCUMENTS}`;
  return { ok: false, kind: 'unsupported', message, planName, reasons, notImported };
}

export function mapPlanDetail(body: unknown): MapResult {
  const data = isRecord(body) ? body.data : undefined;
  if (!isRecord(data)) return fail('The response did not contain plan data.');

  const planName = readableText(data.displayName);
  if (data.fuelType === 'GAS') {
    const gas = flag('tariff', {
      what: 'Gas plan',
      why: 'Quokka compares electricity plans only',
    });
    return refuse(planName, [gas], []);
  }
  const contract = data.electricityContract;
  if (!isRecord(contract)) return fail('The response did not contain an electricity contract.');
  const periods = Array.isArray(contract.tariffPeriod) ? contract.tariffPeriod : [];
  if (periods.length === 0 || !periods.every(isRecord)) {
    return fail('The response did not contain a usable tariff period.');
  }

  // The area is the first reason, because it applies whatever else is wrong with the plan. A
  // malformed response has already kept its single error line (ADR-0018).
  const reasons = [...areaReasons(data.geography), ...refusalReasons(contract, periods as Rec[])];
  const controlledLoad = mapControlledLoad(contract.controlledLoad);
  const feedIn = mapFeedIn(contract.solarFeedInTariff);
  const discounts = mapDiscounts(contract.discounts);
  const flagged = [
    ...controlledLoad.notImported,
    ...feedIn.notImported,
    // A refused plan fills in no rate, so it does not say that one was left at 0.
    ...(feedIn.leftAtZero && reasons.length === 0
      ? [flag('feed-in', { what: 'Solar feed-in tariff', why: 'feed-in rate left at 0' })]
      : []),
    ...discounts.notImported,
    ...planFlags(data, contract),
  ];
  if (reasons.length > 0) {
    return refuse(planName, reasons, [
      ...flagged,
      ...uniqueFlags((periods as Rec[]).flatMap(periodFlags)),
    ]);
  }

  const period = periods[0] as Rec;
  const isTou = period.rateBlockUType === 'timeOfUseRates';
  if (isTouModel(contract.pricingModel) !== isTou) {
    return fail(
      `This plan's pricing model (${String(contract.pricingModel)}) does not match its rate structure (${String(period.rateBlockUType)}), so Quokka cannot tell how it is priced. ${CHECK_DOCUMENTS}`,
    );
  }

  const singleRate = period.singleRate;
  let flatUnitPrice = 0;
  let tou: Extract<TouMapResult, { ok: true }> | null = null;
  if (isTou) {
    const mapped = mapTouBands(period);
    if (!mapped.ok) return mapped;
    tou = mapped;
  } else {
    const rates = isRecord(singleRate) && Array.isArray(singleRate.rates) ? singleRate.rates : [];
    if (rates.length === 0 || !rates.every(isRecord)) {
      return fail('The response did not contain a usage rate.');
    }
    // One price: periodReasons has already refused stepped rates.
    const rate = rates[0] as Rec;
    if (isPresent(rate.measureUnit) && rate.measureUnit !== 'KWH') {
      return fail('The usage rate is not priced per kWh.');
    }
    const unitPrice = parseAmount(rate.unitPrice);
    if (unitPrice === null) return fail('The usage rate was missing or not a number.');
    flatUnitPrice = unitPrice;
  }

  const supplyCharge = parseAmount(period.dailySupplyCharge);
  if (supplyCharge === null) return fail('The daily supply charge was missing or not a number.');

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
  const plan: TouPlan | FlatPlan = tou
    ? { ...base, type: 'time_of_use', touBands: tou.bands }
    : {
        ...base,
        type: 'flat_rate',
        usage: {
          generalRateCentsPerKwh: dollarsToInclusiveCents(
            FIELD_SINGLE_RATE_UNIT_PRICE,
            flatUnitPrice,
          ),
        },
      };
  return {
    ok: true,
    plan,
    notImported: [...flagged, ...periodFlags(period)],
    adjustments: tou ? tou.adjustments : [],
    notes: [...controlledLoad.notes, ...feedIn.notes, ...discounts.notes],
  };
}
