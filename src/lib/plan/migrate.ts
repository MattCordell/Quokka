/**
 * Rewrites a plan saved or exported before ADR-0019, which had separate CL1 and CL2 fields, into
 * the single controlled load fields. Storage (persistence.ts) and plan-file import (transfer.ts)
 * both use it, so the two cannot drift.
 */

export interface ControlledLoadMerge {
  field: 'rate' | 'supply';
  cl1: number;
  cl2: number;
  kept: number;
}

export interface PlanMigration {
  /** The input itself when it has nothing to migrate. */
  plan: unknown;
  /** Only the values that differed, so one of them was dropped. */
  merged: ControlledLoadMerge[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * Old fields are detected by name, because a bare plan file carries no version. Where the two
 * values differ the higher is kept, so a plan never looks cheaper than it did. A value that is
 * not a finite number (or is missing) is carried over as it is, so validatePlanShape still
 * rejects the plan instead of the value becoming 0.
 */
function mergeBlock(
  block: unknown,
  cl1Key: string,
  cl2Key: string,
  newKey: string,
  field: ControlledLoadMerge['field'],
  merged: ControlledLoadMerge[],
): unknown {
  if (!isRecord(block) || newKey in block || !(cl1Key in block || cl2Key in block)) return block;

  const { [cl1Key]: cl1, [cl2Key]: cl2, ...rest } = block;
  if (!isFiniteNumber(cl1)) return { ...rest, [newKey]: cl1 };
  if (!isFiniteNumber(cl2)) return { ...rest, [newKey]: cl2 };

  const kept = Math.max(cl1, cl2);
  if (cl1 !== cl2) merged.push({ field, cl1, cl2, kept });
  return { ...rest, [newKey]: kept };
}

export function migratePlan(value: unknown): PlanMigration {
  const merged: ControlledLoadMerge[] = [];
  if (!isRecord(value)) return { plan: value, merged };

  const controlledLoad = mergeBlock(
    value.controlledLoad,
    'cl1RateCentsPerKwh',
    'cl2RateCentsPerKwh',
    'rateCentsPerKwh',
    'rate',
    merged,
  );
  const supply = mergeBlock(
    value.supply,
    'cl1CentsPerDay',
    'cl2CentsPerDay',
    'controlledLoadCentsPerDay',
    'supply',
    merged,
  );

  if (controlledLoad === value.controlledLoad && supply === value.supply) {
    return { plan: value, merged };
  }
  return { plan: { ...value, supply, controlledLoad }, merged };
}
