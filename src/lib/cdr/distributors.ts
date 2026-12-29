/**
 * The two Queensland distributors, and how a published `geography.distributors` is read for them
 * (#101). The plan dropdowns group by the exact name. Refusing an import is looser, because it
 * blocks the user.
 */
import { textList } from './flags';

/** Spelt as Energy Made Easy publishes them. */
export const DISTRIBUTORS = ['Energex', 'Ergon'] as const;
export type Distributor = (typeof DISTRIBUTORS)[number];

/** The Queensland distributors in the list, ignoring letter case. */
export function queenslandDistributors(listed: unknown): Distributor[] {
  if (!Array.isArray(listed)) return [];
  const names = new Set(listed.map((d) => String(d).trim().toLowerCase()));
  return DISTRIBUTORS.filter((d) => names.has(d.toLowerCase()));
}

// A distributor's name as the first word, so "Ergon Energy" counts and "Ergonomic" does not.
const QUEENSLAND_NAME = new RegExp(`^(${DISTRIBUTORS.join('|')})\\b`, 'i');

/**
 * True if the list names at least one network and none of them is a Queensland one. A list with no
 * readable name is false: Quokka cannot tell which network it means.
 */
export function namesOtherNetworksOnly(listed: unknown): boolean {
  const names = textList(listed);
  return names.length > 0 && !names.some((name) => QUEENSLAND_NAME.test(name));
}
