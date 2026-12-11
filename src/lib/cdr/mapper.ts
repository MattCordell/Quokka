/**
 * Maps a CDR Get Generic Plan Detail response to a Quokka Plan (ADR-0018). Framework-agnostic
 * (ADR-0013): no Svelte or DOM imports. Phase 2a skeleton scope: electricity plans with one
 * single-rate tariff period become a FlatPlan; everything else is either rejected with a clear
 * reason or listed as "not imported". Nothing is silently dropped.
 */
import type { FlatPlan } from '../plan/types';
import {
  FIELD_DAILY_SUPPLY_CHARGE,
  FIELD_SINGLE_RATE_UNIT_PRICE,
  dollarsToInclusiveCents,
} from './gst';

export type MapFailureKind = 'time-of-use' | 'unsupported' | 'unexpected';

export type MapResult =
  | { ok: true; plan: FlatPlan; notImported: string[] }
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
const KNOWN_PERIOD_KEYS = new Set([
  'type',
  'displayName',
  'startDate',
  'endDate',
  'timeZone',
  'dailySupplyChargeType',
  'dailySupplyCharge',
  'rateBlockUType',
  'singleRate',
  'demandCharges', // listed explicitly below
]);
const KNOWN_SINGLE_RATE_KEYS = new Set([
  'displayName',
  'description',
  'period',
  'rates',
  'generalUnitPrice', // listed explicitly below
]);
const KNOWN_RATE_KEYS = new Set(['unitPrice', 'measureUnit', 'volume']);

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
  const isTouPeriod = (p: Rec) => p.rateBlockUType === 'timeOfUseRates';
  if (pricingModel.startsWith('TIME_OF_USE') || (periods as Rec[]).some(isTouPeriod)) {
    return fail('time-of-use', 'Time-of-use import is not yet supported.');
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
  if (period.rateBlockUType !== 'singleRate') {
    return fail(
      'unsupported',
      "This plan's rate structure is not supported (for example demand charges). Check the retailer's plan documents.",
    );
  }
  if (pricingModel !== 'SINGLE_RATE' && pricingModel !== 'SINGLE_RATE_CONT_LOAD') {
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
  const supplyCharge = parseAmount(period.dailySupplyCharge);
  if (unitPrice === null) return fail('unexpected', 'The usage rate was missing or not a number.');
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
  notImported.push(...otherDetails(period, KNOWN_PERIOD_KEYS, 'tariff period'));
  notImported.push(...otherDetails(singleRate, KNOWN_SINGLE_RATE_KEYS, 'single rate'));
  notImported.push(...otherDetails(rate, KNOWN_RATE_KEYS, 'rate'));
  if (isPresent(period.demandCharges)) notImported.push('Demand charges');
  if (isPresent(isRecord(singleRate) ? singleRate.generalUnitPrice : undefined)) {
    notImported.push('General unit price for usage above an included amount');
  }

  const plan: FlatPlan = {
    id: typeof data.planId === 'string' ? data.planId : '',
    type: 'flat_rate',
    name: typeof data.displayName === 'string' ? data.displayName : '',
    retailer: typeof data.brandName === 'string' ? data.brandName : '',
    supply: {
      generalCentsPerDay: dollarsToInclusiveCents(FIELD_DAILY_SUPPLY_CHARGE, supplyCharge),
      cl1CentsPerDay: 0,
      cl2CentsPerDay: 0,
    },
    usage: {
      generalRateCentsPerKwh: dollarsToInclusiveCents(FIELD_SINGLE_RATE_UNIT_PRICE, unitPrice),
    },
    controlledLoad: { cl1RateCentsPerKwh: 0, cl2RateCentsPerKwh: 0 },
    feedInRateCentsPerKwh: 0,
    discounts: [],
  };

  return { ok: true, plan, notImported };
}
