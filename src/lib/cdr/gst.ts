/**
 * GST treatment of each CDR field the mapper reads (ADR-0018, PRD risk 8). Quokka stores every
 * rate GST-inclusive, but the Consumer Data Standards (CDS) are not uniform: most amounts are
 * quoted exclusive of GST. One row per field, each citing the CDS version it was checked
 * against. Re-check this table whenever the CDS change. Do not infer a row from the PRD.
 *
 * Source for every row below: CDS Energy API swagger (cds_energy.json), version 1.36.0,
 * https://consumerdatastandardsaustralia.github.io/standards/
 */

export const CDS_VERSION = '1.36.0';

/** AU GST rate, 10%. */
export const GST_MULTIPLIER = 1.1;

export type GstTreatment = 'exclusive' | 'inclusive';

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
