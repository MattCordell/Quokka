/**
 * Plan ID prefix -> brand path lookup (ADR-0018). The table is committed JSON, refreshed by
 * hand; the shared CDR host is one constant in client.ts, never repeated per row.
 */
import table from './brand-paths.json';

interface BrandPathRow {
  prefix: string;
  brandPath: string;
}

const rows: readonly BrandPathRow[] = table;

/** Returns the brand path for a plan ID prefix (case-insensitive), or null if unknown. */
export function lookupBrandPath(prefix: string): string | null {
  const wanted = prefix.toUpperCase();
  return rows.find((row) => row.prefix === wanted)?.brandPath ?? null;
}
