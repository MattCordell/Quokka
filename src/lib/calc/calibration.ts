import type { FlatPlan } from '../plan/types';
import { CalcError, type Bill, type CategoryUsage, type Period, type TotalBasis } from './types';
import { daysInPeriod } from './period';
import { priceFlatBill } from './flat';

/**
 * Manually-entered single-bill totals (PRD §5.2, Calibration Check). `controlledLoadKwh` is `null`
 * when the household has no such circuit — distinct from a genuine 0 kWh (ADR-0002). Flat-rate only:
 * manual totals carry no timestamps, so there is no TOU equivalent.
 */
export interface ManualBillInput {
  period: Period;
  generalKwh: number;
  controlledLoadKwh: number | null;
  /** Used only when `controlledLoadKwh` is entered. A whole number, at least 1; 1 if omitted. */
  controlledLoadCircuits?: number;
  feedInKwh: number;
  actualCents: number;
}

export interface CalibrationResult {
  bill: Bill;
  actualCents: number;
  /** Which of the bill's two totals this result compares against (ADR-0007's ranking default). */
  basis: TotalBasis;
  /** Calculated total minus actual, in cents (signed). */
  differenceCents: number;
  /** 100 * differenceCents / actualCents; null when actualCents is 0 (division undefined). */
  variancePct: number | null;
}

/**
 * Shapes manually-entered category totals into a CategoryUsage. A `null` controlled load leaves its
 * `mappedCategories` flag false, so `priceFlatBill`'s ADR-0002 gate renders it "not applicable";
 * entering a figure (including 0) marks that circuit as present. Solar is never gated. Manual
 * totals aren't interval reads, so `hasNonActualReads` is always false, and a mapped category's
 * `daysWithData` is set to the full period length — a manually-entered total carries no gaps to
 * disclose. An unmapped Controlled Load gets `daysWithData` 0, not the full period, matching
 * `aggregateUsage`'s own convention that an unmapped category has no data (ADR-0002) — asserting
 * full coverage for a circuit that isn't there would be the one `daysWithData` invariant broken
 * on purpose.
 */
export function manualCategoryUsage(input: ManualBillInput): CategoryUsage {
  const days = daysInPeriod(input.period);
  const hasControlledLoad = input.controlledLoadKwh !== null;
  const circuits = input.controlledLoadCircuits ?? 1;
  if (hasControlledLoad && !(Number.isInteger(circuits) && circuits >= 1)) {
    throw new CalcError(
      'The number of controlled load circuits must be a whole number, 1 or more.',
    );
  }
  return {
    kwhByCategory: {
      General: input.generalKwh,
      ControlledLoad: input.controlledLoadKwh ?? 0,
      Generation: input.feedInKwh,
      Ignore: 0,
    },
    mappedCategories: {
      General: true,
      ControlledLoad: hasControlledLoad,
      Generation: true,
      Ignore: false,
    },
    controlledLoadCircuits: hasControlledLoad ? circuits : 0,
    hasNonActualReads: false,
    nonActualDayCount: 0,
    daysWithData: {
      General: days,
      ControlledLoad: hasControlledLoad ? days : 0,
      Generation: days,
      Ignore: 0,
    },
  };
}

/**
 * Runs manually-entered bill totals through the same flat-rate pricer used for interval data
 * (`priceFlatBill`) — no parallel calc path — and compares the result to the entered actual
 * total (PRD §7.5 Calibration Check). `basis` defaults to 'bestCase' (ADR-0007's ranking
 * default); the fixture plan carries no discounts, so both totals coincide for existing callers.
 */
export function computeCalibration(
  plan: FlatPlan,
  input: ManualBillInput,
  basis: TotalBasis = 'bestCase',
): CalibrationResult {
  const days = daysInPeriod(input.period);
  const bill = priceFlatBill(plan, manualCategoryUsage(input), days, input.period);
  const totalCents = basis === 'guaranteed' ? bill.guaranteedTotalCents : bill.bestCaseTotalCents;
  const differenceCents = totalCents - input.actualCents;
  const variancePct = input.actualCents === 0 ? null : (differenceCents / input.actualCents) * 100;
  return { bill, actualCents: input.actualCents, basis, differenceCents, variancePct };
}
