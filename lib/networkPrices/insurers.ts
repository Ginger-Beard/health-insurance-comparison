// Insurer text -> the price service's payer id. The one place that knows how carriers are
// written on plan documents. Insurer names are used here only as identifiers.
//
// Whether the service currently has data for a payer is NOT decided here: the lookup reads
// the payer list from the service's status response. This file only says which id to ask for.

export interface PayerPattern {
  /** The service's payer id. */
  payer: string;
  /** How the app names the carrier. */
  label: string;
  pattern: RegExp;
}

/**
 * Checked in order; the first match wins. Anthem is a Blue Cross Blue Shield licensee but the
 * service publishes it separately, so it is checked before the generic Blue Cross pattern.
 */
export const PAYER_PATTERNS: readonly PayerPattern[] = [
  { payer: 'anthem', label: 'Anthem', pattern: /\banthem\b/i },
  { payer: 'cigna', label: 'Cigna', pattern: /\bcigna\b/i },
  { payer: 'aetna', label: 'Aetna', pattern: /\baetna\b/i },
  { payer: 'uhc', label: 'UnitedHealthcare', pattern: /\bunited\s*health\s*care\b|\bunitedhealthcare\b|\buhc\b|\bunited\s+healthcare\b/i },
  { payer: 'bcbs', label: 'Blue Cross Blue Shield', pattern: /\bblue\s*cross\b|\bblue\s*shield\b|\bbcbs\w*\b/i },
];

/** The service's payer id for a piece of insurer text, or null when it is not a carrier we know. */
export function payerForInsurer(text: string | undefined | null): string | null {
  if (!text) return null;
  for (const p of PAYER_PATTERNS) if (p.pattern.test(text)) return p.payer;
  return null;
}

/** How the app names a payer id ("cigna" -> "Cigna"); unknown ids are returned as given. */
export function payerLabel(payer: string): string {
  return PAYER_PATTERNS.find((p) => p.payer === payer)?.label ?? payer;
}

const INSURER_WORDS = /\b(health|insurance|assurance|plan|care|mutual|cooperative|alliance|life|benefit|hmo|blue)\b/i;

/**
 * The insurer named in an SBC.
 *  1. A known carrier in the header (sponsor line), else in the network-provider answer (its
 *     URL usually names the carrier), else the carrier named most often in the whole text.
 *  2. Otherwise the header's sponsor ("Name: Plan") when it reads like an insurer's name.
 * Returns the carrier's label for known carriers, else the sponsor text.
 */
export function detectInsurer(input: { header: string[]; sponsor?: string; networkAnswer?: string; text: string }): string | undefined {
  const known = (s: string | undefined) => {
    if (!s) return undefined;
    for (const p of PAYER_PATTERNS) if (p.pattern.test(s)) return p.label;
    return undefined;
  };
  const fromHeader = known(input.sponsor) ?? known(input.header.join('\n'));
  if (fromHeader) return fromHeader;
  const fromAnswer = known(input.networkAnswer);
  if (fromAnswer) return fromAnswer;
  let best: { label: string; n: number } | undefined;
  for (const p of PAYER_PATTERNS) {
    const n = (input.text.match(new RegExp(p.pattern.source, 'gi')) ?? []).length;
    if (n > 0 && (!best || n > best.n)) best = { label: p.label, n };
  }
  if (best) return best.label;
  const sponsor = input.sponsor?.trim();
  if (sponsor && INSURER_WORDS.test(sponsor)) return sponsor;
  return undefined;
}
