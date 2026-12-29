/**
 * GST treatment of each CDR amount or rate the mapper reads (ADR-0018, PRD risk 8), including the
 * ones it only shows in a flag (#81). Quokka stores every rate GST-inclusive, but the Consumer Data Standards (CDS) are not uniform: most amounts are
 * quoted exclusive of GST. One row per field, each citing the CDS version it was checked
 * against. Re-check this table whenever the CDS change. Do not infer a row from the PRD.
 *
 * The solar feed-in rows depart from the CDS wording on purpose: the unit price is used as
 * published, because it is a credit and adding GST would overstate it (#77, ADR-0018).
 *
 * Source for every row below: CDS Energy API swagger (cds_energy.json), version 1.36.0,
 * https://consumerdatastandardsaustralia.github.io/standards/
 */

export const CDS_VERSION = '1.36.0';

/** AU GST rate, 10%. */
export const GST_MULTIPLIER = 1.1;

/**
 * 'as-published' = no GST is added, whatever the CDS say; the row's source says why.
 * 'not-applicable' = the field is not a money amount, so there is nothing to convert.
 */
export type GstTreatment = 'exclusive' | 'inclusive' | 'as-published' | 'not-applicable';

export interface GstRow {
  /** Path of the field in a Get Generic Plan Detail response, relative to `data`. */
  cdrField: string;
  gstTreatment: GstTreatment;
  cdsVersion: string;
  /** The schema description the treatment was read from. */
  source: string;
}

export const FIELD_DAILY_SUPPLY_CHARGE = 'electricityContract.tariffPeriod[].dailySupplyCharge';
export const FIELD_SINGLE_RATE_UNIT_PRICE =
  'electricityContract.tariffPeriod[].singleRate.rates[].unitPrice';
export const FIELD_TOU_UNIT_PRICE =
  'electricityContract.tariffPeriod[].timeOfUseRates[].rates[].unitPrice';

export const FIELD_CL_UNIT_PRICE =
  'electricityContract.controlledLoad[].singleRate.rates[].unitPrice';
export const FIELD_CL_DAILY_SUPPLY_CHARGE =
  'electricityContract.controlledLoad[].singleRate.dailySupplyCharge';
export const FIELD_CL_TOU_UNIT_PRICE =
  'electricityContract.controlledLoad[].timeOfUseRates[].rates[].unitPrice';
export const FIELD_CL_TOU_DAILY_SUPPLY_CHARGE =
  'electricityContract.controlledLoad[].timeOfUseRates[].dailySupplyCharge';
export const FIELD_FEED_IN_UNIT_PRICE =
  'electricityContract.solarFeedInTariff[].singleTariff.rates[].unitPrice';
export const FIELD_FEED_IN_TIME_VARYING_UNIT_PRICE =
  'electricityContract.solarFeedInTariff[].timeVaryingTariffs[].rates[].unitPrice';

export const FIELD_DISCOUNT_PERCENT_OF_BILL_RATE =
  'electricityContract.discounts[].percentOfBill.rate';
export const FIELD_DISCOUNT_PERCENT_OF_USE_RATE =
  'electricityContract.discounts[].percentOfUse.rate';
export const FIELD_DISCOUNT_FIXED_AMOUNT = 'electricityContract.discounts[].fixedAmount.amount';
export const FIELD_DISCOUNT_THRESHOLD_RATE =
  'electricityContract.discounts[].percentOverThreshold.rate';
export const FIELD_DISCOUNT_THRESHOLD_USAGE_AMOUNT =
  'electricityContract.discounts[].percentOverThreshold.usageAmount';

export const FIELD_GENERAL_UNIT_PRICE =
  'electricityContract.tariffPeriod[].singleRate.generalUnitPrice';
export const FIELD_DEMAND_CHARGE_AMOUNT =
  'electricityContract.tariffPeriod[].demandCharges[].amount';
export const FIELD_FEE_AMOUNT = 'electricityContract.fees[].amount';
export const FIELD_FEE_RATE = 'electricityContract.fees[].rate';
export const FIELD_GREEN_TIER_AMOUNT = 'electricityContract.greenPowerCharges[].tiers[].amount';
export const FIELD_GREEN_TIER_RATE = 'electricityContract.greenPowerCharges[].tiers[].rate';
export const FIELD_GREEN_TIER_PERCENT =
  'electricityContract.greenPowerCharges[].tiers[].percentGreen';
export const FIELD_INTRINSIC_GREEN_PERCENT =
  'electricityContract.intrinsicGreenPower.greenPercentage';
export const FIELD_METERING_MINIMUM = 'meteringCharges[].minimumValue';
export const FIELD_METERING_MAXIMUM = 'meteringCharges[].maximumValue';

export const GST_MAPPING: readonly GstRow[] = [
  {
    cdrField: FIELD_DAILY_SUPPLY_CHARGE,
    gstTreatment: 'exclusive',
    cdsVersion: CDS_VERSION,
    source:
      'EnergyPlanTariffPeriodV2.dailySupplyCharge: "The amount of access charge for the tariff period, in dollars per day exclusive of GST."',
  },
  {
    cdrField: FIELD_SINGLE_RATE_UNIT_PRICE,
    gstTreatment: 'exclusive',
    cdsVersion: CDS_VERSION,
    source:
      'EnergyPlanControlledLoadV2_singleRate_rates.unitPrice (shared by tariffPeriod.singleRate.rates): "Unit price of usage per measure unit (exclusive of GST)."',
  },
  {
    cdrField: FIELD_TOU_UNIT_PRICE,
    gstTreatment: 'exclusive',
    cdsVersion: CDS_VERSION,
    source:
      'EnergyPlanTariffPeriodV2_timeOfUseRates.rates items are EnergyPlanControlledLoadV2_singleRate_rates, so unitPrice reads: "Unit price of usage per measure unit (exclusive of GST)." Read from the 1.36.0 schema for this row, not copied from the single-rate row.',
  },
  {
    cdrField: FIELD_CL_UNIT_PRICE,
    gstTreatment: 'exclusive',
    cdsVersion: CDS_VERSION,
    source:
      'EnergyPlanControlledLoadV2_singleRate_rates.unitPrice: "Unit price of usage per measure unit (exclusive of GST)."',
  },
  {
    cdrField: FIELD_CL_DAILY_SUPPLY_CHARGE,
    gstTreatment: 'exclusive',
    cdsVersion: CDS_VERSION,
    source:
      'EnergyPlanControlledLoadV2_singleRate.dailySupplyCharge: "The daily supply charge (exclusive of GST) for this controlled load tier."',
  },
  {
    cdrField: FIELD_CL_TOU_UNIT_PRICE,
    gstTreatment: 'exclusive',
    cdsVersion: CDS_VERSION,
    source:
      'EnergyPlanControlledLoadV2_timeOfUseRates.rates.unitPrice: "Unit price of usage per measure unit (exclusive of GST)." Shown in a flag only (#81).',
  },
  {
    cdrField: FIELD_CL_TOU_DAILY_SUPPLY_CHARGE,
    gstTreatment: 'exclusive',
    cdsVersion: CDS_VERSION,
    source:
      'EnergyPlanControlledLoadV2_timeOfUseRates.dailySupplyCharge: "The daily supply charge (exclusive of GST) for this controlled load tier." Shown in a flag only (#81).',
  },
  {
    cdrField: FIELD_FEED_IN_UNIT_PRICE,
    gstTreatment: 'as-published',
    cdsVersion: CDS_VERSION,
    source:
      'EnergyPlanSolarFeedInTariffV3_singleTariff_rates.unitPrice: "Unit price of usage per measure unit (exclusive of GST)." Departure (#77): the published value is used with no x1.1. A household credit normally carries no GST; some retailers (Origin, Red Energy, GloBird) describe the published value as GST-inclusive "if any", others (EnergyAustralia, AGL, Alinta) as "excl. GST". Adding GST would overstate the credit.',
  },
  {
    cdrField: FIELD_FEED_IN_TIME_VARYING_UNIT_PRICE,
    gstTreatment: 'as-published',
    cdsVersion: CDS_VERSION,
    source:
      'EnergyPlanSolarFeedInTariffV3_timeVaryingTariffs.rates items are EnergyPlanSolarFeedInTariffV3_singleTariff_rates, so unitPrice reads: "Unit price of usage per measure unit (exclusive of GST)." Departure (#91): used as published, for the same reason as the single-tariff feed-in row.',
  },
  {
    cdrField: FIELD_DISCOUNT_PERCENT_OF_BILL_RATE,
    gstTreatment: 'not-applicable',
    cdsVersion: CDS_VERSION,
    source:
      'EnergyPlanDiscounts_percentOfBill.rate: "The rate of the discount applied to the bill amount." A proportion, so the same discount applies to GST-inclusive charges (#78).',
  },
  {
    cdrField: FIELD_DISCOUNT_PERCENT_OF_USE_RATE,
    gstTreatment: 'not-applicable',
    cdsVersion: CDS_VERSION,
    source:
      'EnergyPlanDiscounts_percentOfUse.rate: "The rate of the discount applied to the _usageamount_." A proportion, so the same discount applies to GST-inclusive charges (#78).',
  },
  {
    cdrField: FIELD_DISCOUNT_FIXED_AMOUNT,
    gstTreatment: 'as-published',
    cdsVersion: CDS_VERSION,
    source:
      'EnergyPlanDiscounts_fixedAmount.amount: "The amount of the discount." The CDS do not mention GST. The amount appears only in the "not imported" text, never in a bill (#78).',
  },
  {
    cdrField: FIELD_DISCOUNT_THRESHOLD_RATE,
    gstTreatment: 'not-applicable',
    cdsVersion: CDS_VERSION,
    source:
      'EnergyPlanDiscounts_percentOverThreshold.rate: "The rate of the discount over the usage amount." A proportion, shown only in the "not imported" text (#78).',
  },
  {
    cdrField: FIELD_DISCOUNT_THRESHOLD_USAGE_AMOUNT,
    gstTreatment: 'as-published',
    cdsVersion: CDS_VERSION,
    source:
      'EnergyPlanDiscounts_percentOverThreshold.usageAmount: "The usage amount threshold above which the discount applies." The CDS do not mention GST or give a unit. It appears only in the "not imported" text (#78).',
  },
  {
    cdrField: FIELD_GENERAL_UNIT_PRICE,
    gstTreatment: 'inclusive',
    cdsVersion: CDS_VERSION,
    source:
      'EnergyPlanTariffPeriodV2_singleRate.generalUnitPrice: "The block rate (unit price) for any usage above the included fixed usage, in dollars per kWh inclusive of GST." Shown in a flag only (#81).',
  },
  {
    cdrField: FIELD_DEMAND_CHARGE_AMOUNT,
    gstTreatment: 'exclusive',
    cdsVersion: CDS_VERSION,
    source:
      'EnergyPlanTariffPeriodV2_demandCharges.amount: "The charge amount per measure unit exclusive of GST." Shown in a flag only, as published (#81).',
  },
  {
    cdrField: FIELD_FEE_AMOUNT,
    gstTreatment: 'as-published',
    cdsVersion: CDS_VERSION,
    source:
      'EnergyPlanContract_fees.amount: "The fee amount." The CDS do not mention GST. Shown in a flag only (#81).',
  },
  {
    cdrField: FIELD_FEE_RATE,
    gstTreatment: 'not-applicable',
    cdsVersion: CDS_VERSION,
    source:
      'EnergyPlanContract_fees.rate: "The fee rate." A proportion, shown in a flag only (#81).',
  },
  {
    cdrField: FIELD_GREEN_TIER_AMOUNT,
    gstTreatment: 'as-published',
    cdsVersion: CDS_VERSION,
    source:
      'EnergyPlanGreenPowerCharge_tiers.amount: "The amount of the charge if the type implies the application of a fixed amount." The CDS do not mention GST. Shown in a flag only (#81).',
  },
  {
    cdrField: FIELD_GREEN_TIER_RATE,
    gstTreatment: 'not-applicable',
    cdsVersion: CDS_VERSION,
    source:
      'EnergyPlanGreenPowerCharge_tiers.rate: "The rate of the charge if the type implies the application of a rate." A proportion, shown in a flag only (#81).',
  },
  {
    cdrField: FIELD_GREEN_TIER_PERCENT,
    gstTreatment: 'not-applicable',
    cdsVersion: CDS_VERSION,
    source:
      'EnergyPlanGreenPowerCharge_tiers.percentGreen: "The upper percentage of green power used applicable for this tier." Not money (#81).',
  },
  {
    cdrField: FIELD_INTRINSIC_GREEN_PERCENT,
    gstTreatment: 'not-applicable',
    cdsVersion: CDS_VERSION,
    source:
      'EnergyPlanContract_intrinsicGreenPower.greenPercentage: "Percentage of green power intrinsically included in the plan." Not money (#81).',
  },
  {
    cdrField: FIELD_METERING_MINIMUM,
    gstTreatment: 'as-published',
    cdsVersion: CDS_VERSION,
    source:
      'EnergyPlanDetail meteringCharges.minimumValue: "Minimum value of the charge if the charge is a range or the absolute value of the charge if no range is specified." The CDS do not mention GST. Shown in a flag only (#81).',
  },
  {
    cdrField: FIELD_METERING_MAXIMUM,
    gstTreatment: 'as-published',
    cdsVersion: CDS_VERSION,
    source:
      'EnergyPlanDetail meteringCharges.maximumValue: "The upper limit of the charge if the charge could occur in a range." The CDS do not mention GST. Shown in a flag only (#81).',
  },
];

/** What to say about GST beside an amount shown as published: only what the CDS state. */
export function gstWording(cdrField: string): string {
  const row = GST_MAPPING.find((r) => r.cdrField === cdrField);
  if (row?.gstTreatment === 'exclusive') return ' excl. GST';
  return row?.gstTreatment === 'inclusive' ? ' incl. GST' : '';
}

/**
 * Converts a CDR dollar amount to GST-inclusive cents using the row for `cdrField`. Dollars to
 * cents is x100 with no rounding (ADR-0004: only the final bill total is rounded).
 *
 * The last toPrecision step only strips binary floating-point noise (1.1 * 0.2416 * 100 would
 * otherwise print as 26.576000000000004); it keeps 12 significant digits, far beyond any rate
 * the CDR publishes, so it never changes a value in a way a bill could show.
 */
export function dollarsToInclusiveCents(cdrField: string, dollars: number): number {
  const row = GST_MAPPING.find((r) => r.cdrField === cdrField);
  if (!row) throw new Error(`No GST mapping row for CDR field ${cdrField}`);
  if (row.gstTreatment === 'not-applicable') {
    throw new Error(`CDR field ${cdrField} is not a dollar amount`);
  }
  const inclusiveDollars = row.gstTreatment === 'exclusive' ? dollars * GST_MULTIPLIER : dollars;
  return Number((inclusiveDollars * 100).toPrecision(12));
}
