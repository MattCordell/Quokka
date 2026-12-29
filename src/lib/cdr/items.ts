/**
 * Flags for the parts of a plan that Quokka never imports: one per published item, with its
 * name, amount and frequency (#81). Amounts are shown as published, and GST is mentioned only
 * where the CDS state it (the GST mapping table).
 */
import { namesOtherNetworksOnly } from './distributors';
import { knownKeys } from './fields';
import {
  dollars,
  enumName,
  flag,
  frequency,
  otherDetails,
  chargeRate,
  priced,
  quoted,
  recordList,
  share,
  textList,
  uniqueFlags,
  type FlagCategory,
  type ImportFlag,
  networkNames,
} from './flags';
import {
  FIELD_CL_DAILY_SUPPLY_CHARGE,
  FIELD_CL_TOU_DAILY_SUPPLY_CHARGE,
  FIELD_CL_TOU_UNIT_PRICE,
  FIELD_CL_UNIT_PRICE,
  FIELD_DEMAND_CHARGE_AMOUNT,
  FIELD_FEED_IN_UNIT_PRICE,
  FIELD_GENERAL_UNIT_PRICE,
  gstWording,
} from './gst';
import {
  OPEN_END_DATE,
  entryList,
  entryName,
  isPresent,
  isRecord,
  readableText,
  type Rec,
} from './values';

const CONTRACT = 'electricityContract';
const NOT_IN_BILLS = 'not included in bills';

interface ItemSpec {
  category: FlagCategory;
  what: string;
  /** Keys the wording reads. Any other key on an item is flagged as "other". */
  keys: readonly string[];
  path: string;
  name: (item: Rec) => string;
  details: (item: Rec) => string[];
  why: string;
}

function itemise(value: unknown, spec: ItemSpec): ImportFlag[] {
  const other: ImportFlag[] = [];
  const items = entryList(value).map((item, index) => {
    if (!isRecord(item)) {
      return flag(spec.category, {
        what: `${spec.what} ${index + 1}`,
        why: 'could not be read',
      });
    }
    other.push(
      ...otherDetails(item, knownKeys(spec.path, spec.keys), `${spec.what.toLowerCase()}`),
    );
    return flag(spec.category, {
      what: spec.what,
      name: spec.name(item) || String(index + 1),
      details: spec.details(item),
      why: spec.why,
    });
  });
  return [...items, ...uniqueFlags(other)];
}

/** The CDS measure units, as they are usually written. */
const UNIT_SYMBOLS: Readonly<Record<string, string>> = {
  KWH: 'kWh',
  KVA: 'kVA',
  KVAR: 'kvar',
  KVARH: 'kvarh',
  KW: 'kW',
  DAYS: 'day',
  METER: 'meter',
  MONTH: 'month',
};

/** A published measureUnit in words. The CDS assume KWH for a usage or demand price without one. */
function unitName(value: unknown): string {
  if (!isPresent(value)) return UNIT_SYMBOLS.KWH;
  const text = readableText(value);
  return UNIT_SYMBOLS[text] ?? (text || 'unreadable unit');
}

/**
 * The usage prices in one published rate block, each with its volume cap. `capUnit` is the unit
 * the CDS state for the cap. Where they state none, the cap is read in the rate's own unit.
 */
function usagePrices(block: Rec, field: string, capUnit?: string): string[] {
  return recordList(block.rates).map((rate) => {
    const unit = unitName(rate.measureUnit);
    const price = priced(rate.unitPrice, `per ${unit}${gstWording(field)}`);
    if (!isPresent(rate.volume)) return price;
    const volume = readableText(rate.volume);
    const cap = volume ? `${volume} ${capUnit ?? unit}` : 'a volume that could not be read';
    return `${price} up to ${cap}`;
  });
}

/** What a controlled load that Quokka cannot use charges, as published. */
export function controlledLoadPrices(entry: unknown): string[] {
  if (!isRecord(entry)) return [];
  const blocks = [
    {
      block: entry.singleRate,
      unit: FIELD_CL_UNIT_PRICE,
      supply: FIELD_CL_DAILY_SUPPLY_CHARGE,
    },
    ...recordList(entry.timeOfUseRates).map((block) => ({
      block,
      unit: FIELD_CL_TOU_UNIT_PRICE,
      supply: FIELD_CL_TOU_DAILY_SUPPLY_CHARGE,
    })),
  ];
  return blocks.flatMap(({ block, unit, supply }) => {
    if (!isRecord(block)) return [];
    const charge = priced(block.dailySupplyCharge, `per day${gstWording(supply)}`);
    // The CDS give a controlled load cap in kWh, whatever unit the price is in.
    const prices = usagePrices(block, unit, UNIT_SYMBOLS.KWH);
    return [...prices, charge && `supply charge ${charge}`];
  });
}

/** What a feed-in tariff that is not used pays, as published. */
export function feedInPrices(entry: unknown): string[] {
  if (!isRecord(entry)) return [];
  const blocks = [entry.singleTariff, ...recordList(entry.timeVaryingTariffs)];
  return blocks.flatMap((block) =>
    isRecord(block) ? usagePrices(block, FIELD_FEED_IN_UNIT_PRICE) : [],
  );
}

const FEE_TERMS: Readonly<Record<string, string>> = {
  FIXED: 'fixed fee',
  '1_YEAR': 'for a 1-year term',
  '2_YEAR': 'for a 2-year term',
  '3_YEAR': 'for a 3-year term',
  '4_YEAR': 'for a 4-year term',
  '5_YEAR': 'for a 5-year term',
  PERCENT_OF_BILL: '',
  ANNUAL: 'per year',
  DAILY: 'per day',
  WEEKLY: 'per week',
  MONTHLY: 'per month',
  BIANNUAL: 'biannually',
  VARIABLE: 'variable amount',
};

function feeFlags(value: unknown): ImportFlag[] {
  return itemise(value, {
    category: 'fee',
    what: 'Fee',
    keys: ['type', 'term', 'amount', 'rate', 'description'],
    path: `${CONTRACT}.fees[]`,
    name: (fee) => enumName(fee.type),
    details: (fee) => {
      const rate = chargeRate(fee.rate);
      const term = readableText(fee.term);
      return [
        dollars(fee.amount),
        // Only the term says what a rate is a share of, and an unread value is a share of nothing.
        term === 'PERCENT_OF_BILL' && rate.endsWith('%') ? `${rate} of the bill` : rate,
        FEE_TERMS[term] ?? enumName(term),
        quoted(fee.description, 'description'),
      ];
    },
    why: NOT_IN_BILLS,
  });
}

const GREEN_CHARGE_TYPES: Readonly<Record<string, string>> = {
  FIXED_PER_DAY: 'charged per day',
  FIXED_PER_WEEK: 'charged per week',
  FIXED_PER_MONTH: 'charged per month',
  FIXED_PER_UNIT: 'charged per unit',
  PERCENT_OF_USE: 'charged as a share of usage charges',
  PERCENT_OF_BILL: 'charged as a share of the bill',
};

function greenTier(tier: unknown): string {
  if (!isRecord(tier)) return 'a tier could not be read';
  const level = share(tier.percentGreen);
  const price = [dollars(tier.amount), chargeRate(tier.rate)].filter((p) => p !== '').join(' and ');
  return [level && `${level} green`, price].filter((p) => p !== '').join(' costs ');
}

function greenPowerFlags(value: unknown): ImportFlag[] {
  const tierKeys = knownKeys(`${CONTRACT}.greenPowerCharges[].tiers[]`, [
    'percentGreen',
    'rate',
    'amount',
  ]);
  return [
    ...itemise(value, {
      category: 'green-power',
      what: 'Green power charge',
      keys: ['displayName', 'description', 'scheme', 'type', 'tiers'],
      path: `${CONTRACT}.greenPowerCharges[]`,
      name: (charge) => entryName(charge, ''),
      details: (charge) => [
        GREEN_CHARGE_TYPES[readableText(charge.type)] ?? enumName(charge.type),
        isPresent(charge.scheme)
          ? `scheme ${readableText(charge.scheme) || 'could not be read'}`
          : '',
        ...entryList(charge.tiers).map(greenTier),
        quoted(charge.description, 'description'),
      ],
      why: NOT_IN_BILLS,
    }),
    ...uniqueFlags(
      entryList(value).flatMap((charge) =>
        isRecord(charge)
          ? entryList(charge.tiers).flatMap((tier) =>
              otherDetails(tier, tierKeys, 'green power tier'),
            )
          : [],
      ),
    ),
  ];
}

function intrinsicGreenPowerFlags(value: unknown): ImportFlag[] {
  if (!isPresent(value)) return [];
  const included = isRecord(value) ? share(value.greenPercentage) : '';
  return [
    flag('green-power', {
      what: 'Green power included in the plan',
      details: [included],
      why: 'Quokka does not show green power',
    }),
    ...otherDetails(
      value,
      knownKeys(`${CONTRACT}.intrinsicGreenPower`, ['greenPercentage']),
      'included green power',
    ),
  ];
}

function incentiveFlags(value: unknown): ImportFlag[] {
  return itemise(value, {
    category: 'incentive',
    what: 'Incentive',
    keys: ['displayName', 'description', 'category', 'eligibility'],
    path: `${CONTRACT}.incentives[]`,
    name: (incentive) => entryName(incentive, ''),
    details: (incentive) => [
      enumName(incentive.category),
      quoted(incentive.description, 'description'),
      isPresent(incentive.eligibility)
        ? `eligibility ${quoted(incentive.eligibility, 'text')}`
        : '',
    ],
    why: NOT_IN_BILLS,
  });
}

function eligibilityFlags(value: unknown): ImportFlag[] {
  return itemise(value, {
    category: 'eligibility',
    what: 'Eligibility condition',
    keys: ['type', 'information', 'description'],
    path: `${CONTRACT}.eligibility[]`,
    name: (condition) => enumName(condition.type),
    details: (condition) => [
      quoted(condition.information, 'information'),
      quoted(condition.description, 'description'),
    ],
    why: 'Quokka cannot check whether you qualify',
  });
}

function additionalFeeFlags(value: unknown): ImportFlag[] {
  if (!isPresent(value)) return [];
  return [
    flag('fee', {
      what: 'Additional fee information',
      details: [quoted(value, 'text')],
      why: NOT_IN_BILLS,
    }),
  ];
}

/** Incentives, fees, green power, eligibility and free-text fee information. */
export function contractItemFlags(contract: Rec): ImportFlag[] {
  return [
    ...incentiveFlags(contract.incentives),
    ...feeFlags(contract.fees),
    ...greenPowerFlags(contract.greenPowerCharges),
    ...intrinsicGreenPowerFlags(contract.intrinsicGreenPower),
    ...eligibilityFlags(contract.eligibility),
    ...additionalFeeFlags(contract.additionalFeeInformation),
  ];
}

export function meteringFlags(value: unknown): ImportFlag[] {
  return itemise(value, {
    category: 'metering',
    what: 'Metering charge',
    keys: ['displayName', 'description', 'minimumValue', 'maximumValue', 'period'],
    path: 'meteringCharges[]',
    name: (charge) => entryName(charge, ''),
    details: (charge) => {
      const range = [dollars(charge.minimumValue), dollars(charge.maximumValue)]
        .filter((v) => v !== '')
        .join(' to ');
      return [range, frequency(charge.period), quoted(charge.description, 'description')];
    },
    why: NOT_IN_BILLS,
  });
}

const DEMAND_PERIODS: Readonly<Record<string, string>> = {
  DAY: 'day',
  MONTH: 'month',
  TARIFF_PERIOD: 'tariff period',
};

function demandPeriod(value: unknown): string {
  const text = readableText(value);
  return DEMAND_PERIODS[text] ?? enumName(text).toLowerCase();
}

/** The least or most demand a charge applies to, which the CDS give in kW. */
function demandLimit(which: 'minimum' | 'maximum', value: unknown): string {
  if (!isPresent(value)) return '';
  const text = readableText(value);
  return text ? `${which} ${text} kW` : `${which} demand could not be read`;
}

export function demandFlags(value: unknown): ImportFlag[] {
  return itemise(value, {
    category: 'demand',
    what: 'Demand charge',
    keys: [
      'displayName',
      'description',
      'amount',
      'measureUnit',
      'startTime',
      'endTime',
      'days',
      'minDemand',
      'maxDemand',
      'measurementPeriod',
      'chargePeriod',
    ],
    path: `${CONTRACT}.tariffPeriod[].demandCharges[]`,
    name: (charge) => entryName(charge, ''),
    details: (charge) => {
      const amount = dollars(charge.amount);
      const unit = unitName(charge.measureUnit);
      const times = [readableText(charge.startTime), readableText(charge.endTime)]
        .filter((t) => t !== '')
        .join(' to ');
      const days =
        textList(charge.days).join(' ') || (isPresent(charge.days) ? 'unreadable days' : '');
      const price =
        amount && priced(charge.amount, `per ${unit}${gstWording(FIELD_DEMAND_CHARGE_AMOUNT)}`);
      return [
        price || (isPresent(charge.measureUnit) ? `priced per ${unit}` : ''),
        isPresent(charge.chargePeriod) ? `charged per ${demandPeriod(charge.chargePeriod)}` : '',
        isPresent(charge.measurementPeriod)
          ? `measured per ${demandPeriod(charge.measurementPeriod)}`
          : '',
        [times, days].filter((t) => t !== '').join(' on '),
        demandLimit('minimum', charge.minDemand),
        demandLimit('maximum', charge.maxDemand),
        quoted(charge.description, 'description'),
      ];
    },
    why: 'Quokka cannot price demand charges',
  });
}

export function generalUnitPriceFlags(value: unknown): ImportFlag[] {
  if (!isPresent(value)) return [];
  return [
    flag('stepped', {
      what: 'General unit price',
      details: [priced(value, `per kWh${gstWording(FIELD_GENERAL_UNIT_PRICE)}`)],
      why: 'it applies above an included amount, which Quokka cannot price',
    }),
  ];
}

/** Price variation and how long the contract or its prices last. */
export function termFlags(contract: Rec): ImportFlag[] {
  const flags: ImportFlag[] = [];
  const { isFixed, variation, termType, benefitPeriod, onExpiryDescription } = contract;
  if (isFixed === false || isPresent(variation)) {
    flags.push(
      flag('price-change', {
        what: 'Price changes',
        details: [isFixed === false ? 'prices are variable' : '', quoted(variation, 'description')],
        why: 'Quokka uses the prices published today',
      }),
    );
  }
  // ONGOING is a contract with no end, so there is nothing to check.
  if (isPresent(termType) && termType !== 'ONGOING') {
    flags.push(flag('contract-term', { what: 'Contract term', details: [enumName(termType)] }));
  }
  if (isPresent(benefitPeriod)) {
    flags.push(
      flag('contract-term', {
        what: 'Benefit period',
        details: [quoted(benefitPeriod, 'description')],
        why: 'check how long these prices last',
      }),
    );
  }
  if (isPresent(onExpiryDescription)) {
    flags.push(
      flag('contract-term', {
        what: 'When the term ends',
        details: [quoted(onExpiryDescription, 'description')],
      }),
    );
  }
  return flags;
}

const MAX_LISTED_POSTCODES = 10;

function postcodes(value: unknown, what: string): string {
  const list = textList(value);
  if (list.length === 0) return isPresent(value) ? `${what} postcodes could not be read` : '';
  const shown = list.slice(0, MAX_LISTED_POSTCODES).join(' ');
  const more = list.length - MAX_LISTED_POSTCODES;
  return `${what} postcodes ${shown}${more > 0 ? ` and ${more} more` : ''}`;
}

function areaFlags(geography: unknown): ImportFlag[] {
  // Nothing published, so nothing to flag. `{}` is flagged: the CDS require it to name a distributor.
  if (!isRecord(geography) && !isPresent(geography)) return [];
  const area = isRecord(geography) ? geography : {};
  const networks = textList(area.distributors);
  const unnamed = isRecord(geography) ? 'distributor could not be read' : '';
  return [
    flag('availability', {
      what: 'Plan area',
      details: [
        networks.length > 0 ? networkNames(networks) : unnamed,
        postcodes(area.includedPostcodes, 'only'),
        postcodes(area.excludedPostcodes, 'not'),
        isRecord(geography) ? '' : 'could not be read',
      ],
      // A plan refused for its area has just said why, so no address note sits beside it.
      why: namesOtherNetworksOnly(area.distributors) ? '' : 'Quokka does not check your address',
    }),
    ...otherDetails(
      geography,
      knownKeys('geography', ['distributors', 'includedPostcodes', 'excludedPostcodes']),
      'plan area',
    ),
  ];
}

/** Who can get the plan, and until when. */
export function availabilityFlags(data: Rec, contract: Rec): ImportFlag[] {
  const flags: ImportFlag[] = [];
  const { customerType, effectiveTo, geography } = data;
  // The day is what matters; a value that is not a date and time is shown as published.
  const closes = readableText(effectiveTo).replace(/^(\d{4}-\d{2}-\d{2})T.*$/, '$1');
  if (isPresent(customerType) && customerType !== 'RESIDENTIAL') {
    flags.push(
      flag('availability', {
        what: 'Customer type',
        details: [enumName(customerType) || 'could not be read'],
        why: 'the plan is not offered to households',
      }),
    );
  }
  flags.push(...areaFlags(geography));
  if (isPresent(contract.meterTypes)) {
    flags.push(
      flag('availability', {
        what: 'Meter types',
        details: [textList(contract.meterTypes).join(', ') || 'could not be read'],
        why: 'Quokka does not know your meter type',
      }),
    );
  }
  if (isPresent(effectiveTo) && closes !== OPEN_END_DATE) {
    flags.push(
      flag('availability', {
        what: 'Plan closes to new customers',
        details: [closes || 'date could not be read'],
      }),
    );
  }
  return flags;
}
