import type { Plan } from '../plan/types';
import type { DiscountBreakdown } from './discount';
import type { Bill, BandCharge, BillTotals, CategoryUsage } from './types';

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

/** A $0 controlled load usage rate means the plan does not offer controlled load (ADR-0019). */
export function usesRegularTariff(plan: Plan): boolean {
  return plan.controlledLoad.rateCentsPerKwh === 0;
}

/** What controlled load usage costs on a plan's regular tariff; `bands` on a TOU plan only. */
export interface RegularTariffCharge {
  cents: number;
  bands?: BandCharge[];
}

/**
 * Supply/controlled load/solar pricing shared by every Plan type. Only the regular tariff depends
 * on how General usage is priced, so the caller supplies it as `onRegularTariff`, called only
 * when it is needed. ADR-0002: a controlled load charge (supply or usage) counts only if a
 * register is mapped to Controlled Load. ADR-0019: the supply charge is billed once per circuit,
 * and not at all on a plan that does not offer controlled load.
 */
export function priceSupplyClSolar(
  plan: Plan,
  agg: CategoryUsage,
  days: number,
  onRegularTariff: () => RegularTariffCharge,
): Pick<
  Bill,
  | 'supplyCents'
  | 'controlledLoadApplicable'
  | 'controlledLoadCents'
  | 'controlledLoadPricing'
  | 'controlledLoadBands'
  | 'controlledLoadCircuits'
  | 'solarCreditCents'
> {
  const controlledLoadApplicable = agg.mappedCategories.ControlledLoad;
  const controlledLoadCircuits = controlledLoadApplicable ? agg.controlledLoadCircuits : 0;
  const regular = controlledLoadApplicable && usesRegularTariff(plan) ? onRegularTariff() : null;

  const supplyCents =
    plan.supply.generalCentsPerDay * days +
    (regular ? 0 : plan.supply.controlledLoadCentsPerDay * days * controlledLoadCircuits);

  let controlledLoadCents = 0;
  if (regular) controlledLoadCents = regular.cents;
  else if (controlledLoadApplicable) {
    controlledLoadCents = agg.kwhByCategory.ControlledLoad * plan.controlledLoad.rateCentsPerKwh;
  }
  const solarCreditCents = agg.kwhByCategory.Generation * plan.feedInRateCentsPerKwh;

  return {
    supplyCents,
    controlledLoadApplicable,
    controlledLoadCents,
    controlledLoadPricing: regular ? 'regularTariff' : 'controlledLoadRate',
    ...(regular?.bands ? { controlledLoadBands: regular.bands } : {}),
    controlledLoadCircuits,
    solarCreditCents,
  };
}
