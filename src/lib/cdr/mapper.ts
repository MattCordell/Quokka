/**
 * Maps a CDR Get Generic Plan Detail response to a Quokka Plan (ADR-0018). Framework-agnostic
 * (ADR-0013): no Svelte or DOM imports. Phase 2a scope: electricity plans with one whole-year
 * tariff period become a FlatPlan (single rate) or a TouPlan (time of use); everything else is
 * either rejected with a clear reason or listed as "not imported". Nothing is silently dropped.
 *
 * Band Coverage is deliberately not judged here. A TouPlan with a Gap or Overlap is still
 * returned, so the editor can show the named errors and block saving (analyzeCoverage).
 */
import { normalizeInclusiveEnd, parseTime } from '../plan/coverage';
import { TOU_DAYS, type FlatPlan, type Plan, type TouBand, type TouPlan } from '../plan/types';
import {
  FIELD_DAILY_SUPPLY_CHARGE,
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
// Listed to the user when present. Later tickets (#76-#78) move some of these into the mapper.
const NOT_IMPORTED_CONTRACT_PARTS: ReadonlyArray<readonly [string, string]> = [
  ['controlledLoad', 'Controlled load rates and supply charges (CL1/CL2 left at 0)'],
  ['solarFeedInTariff', 'Solar feed-in tariff (feed-in rate left at 0)'],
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
const COVERAGE_INTERVAL_MINUTES = 30;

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

/**
 * CDR publishes window ends as the last minute covered ("20:59"). Quokka stores half-open
 * [start, end) ends (ADR-0001), so an end one minute short of a grid mark is normalised up to it.
 * An end already on a grid mark ("21:00") is exclusive already and is left alone. Same test as
 * the JSON plan import (plan/transfer.ts).
 */
function isInclusiveEnd(hhmm: string): boolean {
  const minute = parseTime(hhmm);
  return (minute + 1) % COVERAGE_INTERVAL_MINUTES === 0 && minute % COVERAGE_INTERVAL_MINUTES !== 0;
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
      let endTime = parseCdrTime(window.endTime, true);
      if (startTime === null || endTime === null) {
        return {
          ok: false,
          kind: 'unexpected',
          message: `A time window for "${label}" had a start or end time Quokka could not read.`,
        };
      }
      if (isInclusiveEnd(endTime)) {
        const normalised = normalizeInclusiveEnd(endTime, COVERAGE_INTERVAL_MINUTES);
        adjustments.add(
          `${label} ${startTime} to ${endTime}: ${endTime} is the last minute covered, so the end was changed to ${normalised}.`,
        );
        endTime = normalised;
      }
      bands.push({ label, startTime, endTime, rateCentsPerKwh, days });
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
  const supportedModels = isTou
    ? ['TIME_OF_USE', 'TIME_OF_USE_CONT_LOAD']
    : ['SINGLE_RATE', 'SINGLE_RATE_CONT_LOAD'];
  if (!supportedModels.includes(pricingModel)) {
    return fail(
      'unsupported',
      "This plan's pricing model is not supported (for example flexible or quota pricing). Check the retailer's plan documents.",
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

  const notImported: string[] = [];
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
      cl1CentsPerDay: 0,
      cl2CentsPerDay: 0,
    },
    controlledLoad: { cl1RateCentsPerKwh: 0, cl2RateCentsPerKwh: 0 },
    feedInRateCentsPerKwh: 0,
    discounts: [],
  };

  if (tou) {
    notImported.push(...tou.notImported);
    const plan: TouPlan = { ...base, type: 'time_of_use', touBands: tou.bands };
    return { ok: true, plan, notImported, adjustments: tou.adjustments };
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
  return { ok: true, plan, notImported, adjustments: [] };
}
