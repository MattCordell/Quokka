/**
 * GST treatment of each CDR field the mapper reads (ADR-0018, PRD risk 8). Quokka stores every
 * rate GST-inclusive, but the Consumer Data Standards (CDS) are not uniform: most amounts are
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

/** 'as-published' = no GST is added, whatever the CDS say; the row's source says why. */
export type GstTreatment = 'exclusive' | 'inclusive' | 'as-published';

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
export const FIELD_FEED_IN_UNIT_PRICE =
  'electricityContract.solarFeedInTariff[].singleTariff.rates[].unitPrice';
export const FIELD_FEED_IN_TIME_VARYING_UNIT_PRICE =
  'electricityContract.solarFeedInTariff[].timeVaryingTariffs[].rates[].unitPrice';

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
];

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
  const inclusiveDollars = row.gstTreatment === 'exclusive' ? dollars * GST_MULTIPLIER : dollars;
  return Number((inclusiveDollars * 100).toPrecision(12));
}
