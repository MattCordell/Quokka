/**
 * The two Queensland distributors, and the one rule for finding them in a published
 * `geography.distributors`. The plan dropdowns and the mapper share it (#101).
 */

/** Spelt as Energy Made Easy publishes them. */
export const DISTRIBUTORS = ['Energex', 'Ergon'] as const;
export type Distributor = (typeof DISTRIBUTORS)[number];

/** The Queensland distributors in the list, ignoring letter case. */
export function queenslandDistributors(listed: unknown): Distributor[] {
  if (!Array.isArray(listed)) return [];
  const names = new Set(listed.map((d) => String(d).trim().toLowerCase()));
  return DISTRIBUTORS.filter((d) => names.has(d.toLowerCase()));
}
