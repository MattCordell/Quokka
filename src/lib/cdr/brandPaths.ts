/**
 * Plan ID prefix -> brand path lookup (ADR-0018). The table is committed JSON, refreshed by
 * hand; the shared CDR host is one constant in client.ts, never repeated per row.
 */
import table from './brand-paths.json';

export interface Retailer {
  /** First three characters of the retailer's plan IDs. */
  prefix: string;
  brandPath: string;
  /** Display name; a brand path such as `sumo-power` is not fit to show users. */
  name: string;
}

const rows: readonly Retailer[] = table;

/** Returns the brand path for a plan ID prefix (case-insensitive), or null if unknown. */
export function lookupBrandPath(prefix: string): string | null {
  const wanted = prefix.toUpperCase();
  return rows.find((row) => row.prefix === wanted)?.brandPath ?? null;
}

/** True if the table holds this brand path exactly. */
export function isKnownBrandPath(brandPath: string): boolean {
  return rows.some((row) => row.brandPath === brandPath);
}

/** Every retailer in the table, sorted by display name. */
export function listRetailers(): Retailer[] {
  return [...rows].sort((a, b) => a.name.localeCompare(b.name, 'en-AU'));
}
