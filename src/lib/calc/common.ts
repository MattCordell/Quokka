import type { Plan } from '../plan/types';
import type { DiscountBreakdown } from './discount';
import type { BillTotals, CategoryUsage } from './types';

/**
 * The sole rounding site (ADR-0004): every Bill component stays full precision, and only the
 * two totals are rounded here, each independently from the full-precision base — bestCaseTotalCents
 * is NOT guaranteedTotalCents - round(conditional), which would compound rounding error.
 */
export function finalizeBill(
  charges: number[],
  credit: number,
  discounts: DiscountBreakdown,
): BillTotals {
  const preDiscountCents = charges.reduce((a, c) => a + c, 0) - credit;
  const { guaranteedCents, conditionalCents } = discounts;
  return {
    preDiscountCents,
    guaranteedDiscountCents: guaranteedCents,
    conditionalDiscountCents: conditionalCents,
    guaranteedTotalCents: Math.round(preDiscountCents - guaranteedCents),
    bestCaseTotalCents: Math.round(preDiscountCents - guaranteedCents - conditionalCents),
  };
}

/** ADR-0003: a 'N' quality flag zeroes that interval; every other flag (including substituted F/S) counts as-is. */
export function resolveIntervalKwh(quality: string, value: number): number {
  return quality === 'N' ? 0 : value;
}

/**
 * Supply/controlled load/solar pricing shared by every Plan type (they live on the common
 * PlanBase fields and don't depend on how General usage is priced). ADR-0002: a controlled load
 * charge (supply or usage) counts only if a register is mapped to Controlled Load. The supply
 * charge is billed once per circuit (ADR-0019).
 */
export function priceSupplyClSolar(
  plan: Plan,
  agg: CategoryUsage,
  days: number,
): {
  supplyCents: number;
  controlledLoadApplicable: boolean;
  controlledLoadCents: number;
  controlledLoadCircuits: number;
  solarCreditCents: number;
} {
  const controlledLoadApplicable = agg.mappedCategories.ControlledLoad;
  const controlledLoadCircuits = controlledLoadApplicable ? agg.controlledLoadCircuits : 0;

  const supplyCents =
    plan.supply.generalCentsPerDay * days +
    plan.supply.controlledLoadCentsPerDay * days * controlledLoadCircuits;

  const controlledLoadCents = controlledLoadApplicable
    ? agg.kwhByCategory.ControlledLoad * plan.controlledLoad.rateCentsPerKwh
    : 0;
  const solarCreditCents = agg.kwhByCategory.Generation * plan.feedInRateCentsPerKwh;

  return {
    supplyCents,
    controlledLoadApplicable,
    controlledLoadCents,
    controlledLoadCircuits,
    solarCreditCents,
  };
}
