/**
 * No silent drops (#81, ADR-0018). Every plan detail field in CDS 1.36.0 must change the plan,
 * produce a note or a flag, or be on the committed descriptive list.
 *
 * The field list below was written from the schema (cds_energy.json, 1.36.0,
 * https://consumerdatastandardsaustralia.github.io/standards/), not from the mapper's own sets,
 * so this does not only prove that the code agrees with itself. Update it with the CDS.
 */
import { describe, expect, it } from 'vitest';
import { DESCRIPTIVE_FIELDS } from './fields';
import { mapPlanDetail } from './mapper';

// The bodies are loose JSON that each case edits, so `any` is deliberate here.
/* eslint-disable @typescript-eslint/no-explicit-any */

const lines = (block: string) =>
  block
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '');

const PLAN_FIELDS = lines(`
  planId
  effectiveFrom
  effectiveTo
  lastUpdated
  displayName
  description
  type
  fuelType
  brand
  brandName
  applicationUri
  additionalInformation
  additionalInformation.overviewUri
  additionalInformation.termsUri
  additionalInformation.eligibilityUri
  additionalInformation.pricingUri
  additionalInformation.bundleUri
  customerType
  geography
  geography.excludedPostcodes
  geography.includedPostcodes
  geography.distributors
  meteringCharges
  meteringCharges[].displayName
  meteringCharges[].description
  meteringCharges[].minimumValue
  meteringCharges[].maximumValue
  meteringCharges[].period
  gasContract
  electricityContract
`);

// Paths below `electricityContract`. `gasContract` has the same schema.
const CONTRACT_FIELDS = lines(`
  additionalFeeInformation
  pricingModel
  timeZone
  isFixed
  variation
  onExpiryDescription
  paymentOption
  intrinsicGreenPower
  intrinsicGreenPower.greenPercentage
  controlledLoad
  controlledLoad[].displayName
  controlledLoad[].rateBlockUType
  controlledLoad[].startDate
  controlledLoad[].endDate
  controlledLoad[].singleRate
  controlledLoad[].singleRate.displayName
  controlledLoad[].singleRate.description
  controlledLoad[].singleRate.dailySupplyCharge
  controlledLoad[].singleRate.rates
  controlledLoad[].singleRate.rates[].unitPrice
  controlledLoad[].singleRate.rates[].measureUnit
  controlledLoad[].singleRate.rates[].volume
  controlledLoad[].singleRate.period
  controlledLoad[].timeOfUseRates
  controlledLoad[].timeOfUseRates[].displayName
  controlledLoad[].timeOfUseRates[].description
  controlledLoad[].timeOfUseRates[].dailySupplyCharge
  controlledLoad[].timeOfUseRates[].rates
  controlledLoad[].timeOfUseRates[].rates[].unitPrice
  controlledLoad[].timeOfUseRates[].rates[].measureUnit
  controlledLoad[].timeOfUseRates[].rates[].volume
  controlledLoad[].timeOfUseRates[].period
  controlledLoad[].timeOfUseRates[].timeOfUse
  controlledLoad[].timeOfUseRates[].timeOfUse[].days
  controlledLoad[].timeOfUseRates[].timeOfUse[].startTime
  controlledLoad[].timeOfUseRates[].timeOfUse[].endTime
  controlledLoad[].timeOfUseRates[].timeOfUse[].additionalInfo
  controlledLoad[].timeOfUseRates[].timeOfUse[].additionalInfoUri
  controlledLoad[].timeOfUseRates[].type
  incentives
  incentives[].displayName
  incentives[].description
  incentives[].category
  incentives[].eligibility
  discounts
  discounts[].displayName
  discounts[].description
  discounts[].type
  discounts[].category
  discounts[].endDate
  discounts[].methodUType
  discounts[].percentOfBill
  discounts[].percentOfBill.rate
  discounts[].percentOfUse
  discounts[].percentOfUse.rate
  discounts[].fixedAmount
  discounts[].fixedAmount.amount
  discounts[].percentOverThreshold
  discounts[].percentOverThreshold.rate
  discounts[].percentOverThreshold.usageAmount
  greenPowerCharges
  greenPowerCharges[].displayName
  greenPowerCharges[].description
  greenPowerCharges[].scheme
  greenPowerCharges[].type
  greenPowerCharges[].tiers
  greenPowerCharges[].tiers[].percentGreen
  greenPowerCharges[].tiers[].rate
  greenPowerCharges[].tiers[].amount
  eligibility
  eligibility[].type
  eligibility[].information
  eligibility[].description
  fees
  fees[].type
  fees[].term
  fees[].amount
  fees[].rate
  fees[].description
  solarFeedInTariff
  solarFeedInTariff[].displayName
  solarFeedInTariff[].description
  solarFeedInTariff[].startDate
  solarFeedInTariff[].endDate
  solarFeedInTariff[].scheme
  solarFeedInTariff[].payerType
  solarFeedInTariff[].tariffUType
  solarFeedInTariff[].singleTariff
  solarFeedInTariff[].singleTariff.rates
  solarFeedInTariff[].singleTariff.rates[].unitPrice
  solarFeedInTariff[].singleTariff.rates[].measureUnit
  solarFeedInTariff[].singleTariff.rates[].volume
  solarFeedInTariff[].singleTariff.period
  solarFeedInTariff[].timeVaryingTariffs
  solarFeedInTariff[].timeVaryingTariffs[].type
  solarFeedInTariff[].timeVaryingTariffs[].displayName
  solarFeedInTariff[].timeVaryingTariffs[].rates
  solarFeedInTariff[].timeVaryingTariffs[].rates[].unitPrice
  solarFeedInTariff[].timeVaryingTariffs[].rates[].measureUnit
  solarFeedInTariff[].timeVaryingTariffs[].rates[].volume
  solarFeedInTariff[].timeVaryingTariffs[].period
  solarFeedInTariff[].timeVaryingTariffs[].timeVariations
  solarFeedInTariff[].timeVaryingTariffs[].timeVariations[].days
  solarFeedInTariff[].timeVaryingTariffs[].timeVariations[].startTime
  solarFeedInTariff[].timeVaryingTariffs[].timeVariations[].endTime
  tariffPeriod
  tariffPeriod[].type
  tariffPeriod[].displayName
  tariffPeriod[].startDate
  tariffPeriod[].endDate
  tariffPeriod[].dailySupplyChargeType
  tariffPeriod[].dailySupplyCharge
  tariffPeriod[].bandedDailySupplyCharges
  tariffPeriod[].bandedDailySupplyCharges[].unitPrice
  tariffPeriod[].bandedDailySupplyCharges[].measureUnit
  tariffPeriod[].bandedDailySupplyCharges[].volume
  tariffPeriod[].timeZone
  tariffPeriod[].rateBlockUType
  tariffPeriod[].singleRate
  tariffPeriod[].singleRate.displayName
  tariffPeriod[].singleRate.description
  tariffPeriod[].singleRate.generalUnitPrice
  tariffPeriod[].singleRate.rates
  tariffPeriod[].singleRate.rates[].unitPrice
  tariffPeriod[].singleRate.rates[].measureUnit
  tariffPeriod[].singleRate.rates[].volume
  tariffPeriod[].singleRate.period
  tariffPeriod[].timeOfUseRates
  tariffPeriod[].timeOfUseRates[].displayName
  tariffPeriod[].timeOfUseRates[].description
  tariffPeriod[].timeOfUseRates[].rates
  tariffPeriod[].timeOfUseRates[].rates[].unitPrice
  tariffPeriod[].timeOfUseRates[].rates[].measureUnit
  tariffPeriod[].timeOfUseRates[].rates[].volume
  tariffPeriod[].timeOfUseRates[].period
  tariffPeriod[].timeOfUseRates[].timeOfUse
  tariffPeriod[].timeOfUseRates[].timeOfUse[].days
  tariffPeriod[].timeOfUseRates[].timeOfUse[].startTime
  tariffPeriod[].timeOfUseRates[].timeOfUse[].endTime
  tariffPeriod[].timeOfUseRates[].type
  tariffPeriod[].demandCharges
  tariffPeriod[].demandCharges[].displayName
  tariffPeriod[].demandCharges[].description
  tariffPeriod[].demandCharges[].amount
  tariffPeriod[].demandCharges[].measureUnit
  tariffPeriod[].demandCharges[].startTime
  tariffPeriod[].demandCharges[].endTime
  tariffPeriod[].demandCharges[].days
  tariffPeriod[].demandCharges[].minDemand
  tariffPeriod[].demandCharges[].maxDemand
  tariffPeriod[].demandCharges[].measurementPeriod
  tariffPeriod[].demandCharges[].chargePeriod
  termType
  benefitPeriod
  terms
  meterTypes
  coolingOffDays
  billFrequency
`);

const ELECTRICITY = CONTRACT_FIELDS.map((f) => `electricityContract.${f}`);
const GAS = CONTRACT_FIELDS.map((f) => `gasContract.${f}`);

/** A single-rate plan with one of each itemised thing, so a change to any of its parts shows. */
function singleRate(): any {
  return {
    data: {
      planId: 'ORI0000000MRE1@EME',
      displayName: 'Base',
      brandName: 'Example Retailer',
      fuelType: 'ELECTRICITY',
      meteringCharges: [{ displayName: 'Meter' }],
      electricityContract: {
        pricingModel: 'SINGLE_RATE',
        isFixed: true,
        fees: [{ type: 'LATE_PAYMENT', term: 'FIXED' }],
        greenPowerCharges: [{ displayName: 'Green', tiers: [{}] }],
        incentives: [{ displayName: 'Gift' }],
        eligibility: [{ type: 'OTHER' }],
        tariffPeriod: [
          {
            displayName: 'Usage',
            rateBlockUType: 'singleRate',
            dailySupplyCharge: '1.0000',
            demandCharges: [{ displayName: 'Demand' }],
            singleRate: { displayName: 'Usage', rates: [{ unitPrice: '0.2500' }] },
          },
        ],
      },
    },
  };
}

function timeOfUse(): any {
  const body = singleRate();
  const contract = body.data.electricityContract;
  contract.pricingModel = 'TIME_OF_USE';
  contract.tariffPeriod = [
    {
      displayName: 'Usage',
      rateBlockUType: 'timeOfUseRates',
      dailySupplyCharge: '1.0000',
      timeOfUseRates: [
        {
          displayName: 'All day',
          type: 'PEAK',
          rates: [{ unitPrice: '0.3000' }],
          timeOfUse: [{ days: ['MON'], startTime: '00:00', endTime: '24:00' }],
        },
      ],
    },
  ];
  return body;
}

/** Two controlled loads with different prices, so the note names both. */
function controlledLoad(): any {
  const body = singleRate();
  const load = (displayName: string, unitPrice: string) => ({
    displayName,
    rateBlockUType: 'singleRate',
    singleRate: { rates: [{ unitPrice }] },
  });
  body.data.electricityContract.controlledLoad = [load('A', '0.1800'), load('B', '0.2000')];
  return body;
}

function feedIn(): any {
  const body = singleRate();
  const tariff = (displayName: string, unitPrice: string) => ({
    displayName,
    payerType: 'RETAILER',
    tariffUType: 'singleTariff',
    singleTariff: { rates: [{ unitPrice }] },
  });
  body.data.electricityContract.solarFeedInTariff = [tariff('A', '0.0500'), tariff('B', '0.0600')];
  return body;
}

/** A capped and an uncapped window at the same hours, which the mapper reads as two steps. */
function timeVaryingFeedIn(): any {
  const body = singleRate();
  const window = (displayName: string, rate: object) => ({
    displayName,
    rates: [rate],
    timeVariations: [{ days: ['MON'], startTime: '10:00', endTime: '14:00' }],
  });
  body.data.electricityContract.solarFeedInTariff = [
    {
      displayName: 'Solar',
      payerType: 'RETAILER',
      tariffUType: 'timeVaryingTariffs',
      timeVaryingTariffs: [
        window('Capped', { unitPrice: '0.1000', volume: 10 }),
        window('Rest', { unitPrice: '0.0600' }),
      ],
    },
  ];
  return body;
}

function discount(method: string): any {
  const body = singleRate();
  body.data.electricityContract.discounts = [
    {
      displayName: 'Discount',
      type: 'CONDITIONAL',
      methodUType: method,
      [method]: { rate: '0.1000', amount: '50.00', usageAmount: '100' },
    },
  ];
  if (method !== 'fixedAmount') delete body.data.electricityContract.discounts[0][method].amount;
  if (method !== 'percentOverThreshold') {
    delete body.data.electricityContract.discounts[0][method].usageAmount;
  }
  if (method === 'fixedAmount') delete body.data.electricityContract.discounts[0][method].rate;
  return body;
}

function baseFor(path: string): any {
  if (path.includes('.timeOfUseRates') && path.includes('.tariffPeriod')) return timeOfUse();
  if (path.includes('.controlledLoad')) return controlledLoad();
  if (path.includes('.timeVaryingTariffs')) return timeVaryingFeedIn();
  if (path.includes('.solarFeedInTariff')) return feedIn();
  if (path.includes('.discounts')) {
    const method = ['percentOfUse', 'fixedAmount', 'percentOverThreshold'].find((m) =>
      path.includes(`.${m}`),
    );
    return discount(method ?? 'percentOfBill');
  }
  return singleRate();
}

/** A value unlike the base's, chosen to be one the field could really hold. */
const VALUES: Record<string, unknown> = {
  effectiveTo: '2027-06-30T00:00:00Z',
  fuelType: 'DUAL',
  customerType: 'BUSINESS',
  geography: { distributors: ['ENERGEX'] },
  'geography.excludedPostcodes': ['4000'],
  'geography.includedPostcodes': ['4000'],
  'geography.distributors': ['ENERGEX'],
  'electricityContract.pricingModel': 'FLEXIBLE',
  'electricityContract.isFixed': false,
  'electricityContract.termType': '1_YEAR',
  'electricityContract.coolingOffDays': 99,
  'electricityContract.tariffPeriod[].startDate': '11-01',
  'electricityContract.tariffPeriod[].dailySupplyCharge': '2.0000',
  'electricityContract.tariffPeriod[].dailySupplyChargeType': 'BAND',
  'electricityContract.tariffPeriod[].demandCharges[].days': ['MON'],
  'electricityContract.tariffPeriod[].singleRate.rates[].unitPrice': '0.3300',
  'electricityContract.tariffPeriod[].singleRate.rates[].measureUnit': 'DAYS',
  'electricityContract.tariffPeriod[].singleRate.rates[].volume': 5,
  'electricityContract.tariffPeriod[].timeOfUseRates[].rates[].unitPrice': '0.3300',
  'electricityContract.tariffPeriod[].timeOfUseRates[].rates[].volume': 5,
  'electricityContract.tariffPeriod[].timeOfUseRates[].timeOfUse[].days': ['TUE'],
  'electricityContract.tariffPeriod[].timeOfUseRates[].timeOfUse[].startTime': '01:00',
  'electricityContract.tariffPeriod[].timeOfUseRates[].timeOfUse[].endTime': '23:00',
  'electricityContract.controlledLoad[].endDate': '2027-06-30',
  'electricityContract.controlledLoad[].singleRate.dailySupplyCharge': '0.5000',
  'electricityContract.controlledLoad[].singleRate.rates[].unitPrice': '0.1500',
  'electricityContract.controlledLoad[].singleRate.rates[].volume': 5,
  'electricityContract.solarFeedInTariff[].endDate': '2027-06-30',
  'electricityContract.solarFeedInTariff[].payerType': 'GOVERNMENT',
  'electricityContract.solarFeedInTariff[].singleTariff.rates[].unitPrice': '0.0100',
  'electricityContract.solarFeedInTariff[].singleTariff.rates[].volume': 5,
  'electricityContract.solarFeedInTariff[].timeVaryingTariffs[].rates[].unitPrice': '0.0100',
  'electricityContract.solarFeedInTariff[].timeVaryingTariffs[].rates[].volume': 20,
  'electricityContract.solarFeedInTariff[].timeVaryingTariffs[].timeVariations[].days': ['TUE'],
  'electricityContract.discounts[].endDate': '2027-06-30',
  'electricityContract.discounts[].type': 'GUARANTEED',
  'electricityContract.discounts[].category': 'PAY_ON_TIME',
  'electricityContract.discounts[].percentOfBill.rate': '0.2000',
  'electricityContract.discounts[].percentOfUse.rate': '0.2000',
  'electricityContract.discounts[].fixedAmount.amount': '60.00',
  'electricityContract.discounts[].percentOverThreshold.rate': '0.2000',
  'electricityContract.discounts[].percentOverThreshold.usageAmount': '200',
};

/** Sets `path` in the response, taking the first entry of each list on the way. */
function set(body: any, path: string, value: unknown) {
  const segments = path.split('.');
  let node = body.data;
  for (const segment of segments.slice(0, -1)) {
    const key = segment.replace('[]', '');
    node[key] ??= segment.endsWith('[]') ? [{}] : {};
    node = segment.endsWith('[]') ? node[key][0] : node[key];
  }
  const last = segments[segments.length - 1];
  expect(node[last], `${path} must be given a new value`).not.toEqual(value);
  node[last] = value;
}

/** The whole result, without the random discount ids. */
function outcome(body: unknown): string {
  return JSON.stringify(mapPlanDetail(body), (key, value) =>
    key === 'discounts' && Array.isArray(value) ? value.map((d) => ({ ...d, id: '' })) : value,
  );
}

function changes(path: string): boolean {
  const body = baseFor(path);
  const before = outcome(body);
  set(body, path, path in VALUES ? VALUES[path] : 'changed');
  return outcome(body) !== before;
}

describe('every CDS 1.36.0 plan detail field', () => {
  it.each([...PLAN_FIELDS, ...ELECTRICITY])('%s', (path) => {
    // A descriptive field changes nothing; every other field must show up somewhere.
    expect(changes(path)).toBe(!(path in DESCRIPTIVE_FIELDS));
  });

  it.each(GAS)('%s is covered by the gas contract flag', (path) => {
    const body = singleRate();
    set(body, path, 'changed');
    const result = mapPlanDetail(body);
    if (!result.ok) throw new Error(result.message);
    expect(result.notImported.map((f) => f.text)).toContain(
      'Gas contract (this is a dual-fuel plan)',
    );
  });

  // A guaranteed discount takes another branch from the conditional one above.
  it.each(['description', 'category', 'endDate'])(
    'shows the %s of a guaranteed discount',
    (key) => {
      const path = `electricityContract.discounts[].${key}`;
      const body = discount('percentOfBill');
      body.data.electricityContract.discounts[0].type = 'GUARANTEED';
      const before = outcome(body);
      set(body, path, path in VALUES ? VALUES[path] : 'changed');
      expect(outcome(body)).not.toBe(before);
    },
  );

  it('has no descriptive entry that the CDS do not define, and a reason for each', () => {
    const schema = new Set([...PLAN_FIELDS, ...ELECTRICITY]);
    for (const [path, reason] of Object.entries(DESCRIPTIVE_FIELDS)) {
      expect(schema.has(path), path).toBe(true);
      expect(reason).not.toBe('');
    }
  });
});
