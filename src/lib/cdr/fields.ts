/**
 * CDS 1.36.0 plan detail fields that describe the offer and cannot change its price or who can
 * get it (#81, ADR-0018). Each is left out of the review panel, for the reason given.
 *
 * A field goes here only for that reason. Every other field the mapper knows either fills the
 * plan or produces a note or flag, and a field it does not know is flagged as "other".
 * Paths are relative to `data`, written as in the CDS schema.
 */
const PERIOD = 'electricityContract.tariffPeriod[]';
const CONTROLLED_LOAD = 'electricityContract.controlledLoad[]';
const FEED_IN = 'electricityContract.solarFeedInTariff[]';

const LINK = 'a link to the retailer’s own pages';
const LABEL = 'a label; the price under it is read separately';
const BLOCK_PERIOD = 'the period for stepped rates, which are flagged when present';
// In a state with daylight saving the two would differ, so a plan for another state is refused
// (#101). One that names no distributor is taken to be a Queensland plan.
const TIME_ZONE = 'Queensland has no daylight saving, so LOCAL and AEST agree there';

export const DESCRIPTIVE_FIELDS: Readonly<Record<string, string>> = {
  effectiveFrom: 'the date the plan was first offered',
  lastUpdated: 'when the published data last changed',
  description: 'marketing text; prices and conditions have their own fields',
  type: 'the kind of offer (standing or market); its prices are published separately',
  brand: 'an internal brand ID; the brand name is imported as the retailer',
  applicationUri: LINK,
  additionalInformation: LINK,
  'additionalInformation.overviewUri': LINK,
  'additionalInformation.termsUri': LINK,
  'additionalInformation.eligibilityUri': LINK,
  'additionalInformation.pricingUri': LINK,
  'additionalInformation.bundleUri': LINK,

  'electricityContract.timeZone': TIME_ZONE,
  'electricityContract.paymentOption':
    'how you can pay; payment fees and discounts are published separately',
  'electricityContract.billFrequency': 'how often the bill arrives; prices are per day and per kWh',
  'electricityContract.coolingOffDays': 'how long you can cancel after signing up',
  'electricityContract.terms': 'general legal text; prices and conditions have their own fields',

  [`${PERIOD}.type`]: 'the kind of charge the period describes; it does not change the rate',
  [`${PERIOD}.displayName`]: LABEL,
  [`${PERIOD}.timeZone`]: TIME_ZONE,
  [`${PERIOD}.singleRate.displayName`]: LABEL,
  [`${PERIOD}.singleRate.description`]: LABEL,
  [`${PERIOD}.singleRate.period`]: BLOCK_PERIOD,
  [`${PERIOD}.timeOfUseRates[].description`]: LABEL,
  [`${PERIOD}.timeOfUseRates[].type`]: 'only used to name a band that has no name',
  [`${PERIOD}.timeOfUseRates[].period`]: BLOCK_PERIOD,

  [`${CONTROLLED_LOAD}.startDate`]: 'when the price first applied; an end date is noted',
  [`${CONTROLLED_LOAD}.singleRate.displayName`]: LABEL,
  [`${CONTROLLED_LOAD}.singleRate.description`]: LABEL,
  [`${CONTROLLED_LOAD}.singleRate.period`]: BLOCK_PERIOD,

  [`${FEED_IN}.description`]: LABEL,
  [`${FEED_IN}.startDate`]: 'when the rate first applied; an end date is noted',
  [`${FEED_IN}.scheme`]: 'the programme the tariff belongs to; who pays it is read separately',
  [`${FEED_IN}.singleTariff.period`]: BLOCK_PERIOD,
  [`${FEED_IN}.timeVaryingTariffs[].type`]: 'only used to name a time window that has no name',
  [`${FEED_IN}.timeVaryingTariffs[].period`]: BLOCK_PERIOD,
};

/**
 * The keys expected at one level of the response: the ones the caller reads or flags, and the
 * descriptive ones at that level. `path` is '' for `data` itself.
 */
export function knownKeys(path: string, readOrFlagged: readonly string[]): ReadonlySet<string> {
  const prefix = path === '' ? '' : `${path}.`;
  const descriptive = Object.keys(DESCRIPTIVE_FIELDS)
    .filter((field) => field.startsWith(prefix) && !field.slice(prefix.length).includes('.'))
    .map((field) => field.slice(prefix.length));
  return new Set([...readOrFlagged, ...descriptive]);
}
