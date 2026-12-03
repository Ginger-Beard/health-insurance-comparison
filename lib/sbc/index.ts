// Rule-based SBC importer: PDF bytes -> draft PlanDoc + audit trail. No network, no LLM.
// See README.md in this folder for the pipeline and how to extend the rules.

import { extractSbcText, SbcExtractError, type ExtractOptions } from './extract';
import { layoutSbc } from './layout';
import { parseSbcDocument, type SbcParseResult } from './parse';

export { extractSbcText, SbcExtractError } from './extract';
export type { ExtractOptions, SbcPage, SbcTextItem, SbcRule, SbcExtractErrorCode } from './extract';
export { layoutSbc, parseSbcPlainText } from './layout';
export type { SbcDocument, SbcServiceRow, SbcQuestionRow, SbcExampleBlock } from './layout';
export { parseSbcDocument, parseSbcText, SERVICE_LABELS } from './parse';
export type { SbcParseResult, SbcField, SbcReviewItem, SbcExample } from './parse';
export { parseCell, interpretCell, toCostShare, deductibleApplies } from './cell';
export type { CellClause, ParsedCell } from './cell';
export { COVERAGE_EXAMPLES, EXAMPLE_BILLS, EXAMPLE_TOLERANCE, checkCoverageExamples, compareExample } from './examples';
export type { CheckedExample, ExampleCheck } from './examples';

/**
 * Import an SBC PDF. Throws SbcExtractError for files that are not PDFs, are encrypted, or
 * have no text layer (scanned). Everything else returns a result, possibly with most fields
 * in `needsReview`.
 */
export async function importSbc(file: ArrayBuffer | Uint8Array, options: ExtractOptions = {}): Promise<SbcParseResult> {
  const pages = await extractSbcText(file, options);
  const doc = layoutSbc(pages);
  const result = parseSbcDocument(doc);
  if (!doc.questions.length && !doc.services.length) {
    throw new SbcExtractError('NOT_AN_SBC', 'This PDF does not look like a Summary of Benefits and Coverage (no "Important Questions" or "Common Medical Event" table found).');
  }
  return result;
}
