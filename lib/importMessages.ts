// Plain-language lines for opening a saved comparison file. The validator's warnings are written
// for maintainers ("prices: older price format ...", "estimateMode: saved before ..."); a user only
// needs to know that an older file was updated, that something they set was adjusted, or that
// some parts could not be read. Pure.

/** The one line shown for a file saved by an older version of the app. */
export const UPGRADED_LINE = 'This file was saved by an older version and has been updated.';

/** Validator warnings that only describe a format migration (paths of the old formats). */
const MIGRATION = /^(prices|estimateMode|household|priceBasis)(\.|:)/;

/**
 * Friendly lines for the warnings of an imported workspace (`validateWorkspace(...).warnings`).
 * `upgraded`: the file's schema version is older than the app's.
 *  - any migration warning, or an older file: one line, UPGRADED_LINE;
 *  - your HSA amount lowered to the legal maximum: said plainly;
 *  - anything else (malformed parts dropped): one line with the count.
 */
export function friendlyImportLines(warnings: readonly string[], upgraded: boolean): string[] {
  const out: string[] = [];
  let migrated = upgraded;
  let other = 0;
  for (const w of warnings) {
    if (MIGRATION.test(w)) {
      migrated = true;
      continue;
    }
    if (w.startsWith('tax.hsaContribution:')) {
      out.push('Your HSA amount was more than the most allowed for this coverage, so it was lowered to the most allowed.');
      continue;
    }
    other += 1;
  }
  if (other > 0) out.push(other === 1 ? 'One part of the file could not be read and was left out.' : `${other} parts of the file could not be read and were left out.`);
  return migrated ? [UPGRADED_LINE, ...out] : out;
}
