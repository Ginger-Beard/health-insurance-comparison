// Ranks the networks (the service's "products") that have providers in the user's state
// against the network text on the plan's documents. Pure; no free-text query ever goes to
// the service: the user picks from the list the service returned, with the best guess
// preselected.
//
// Handles the usual mismatches between marketing names and the service's labels:
//  - initialisms both ways ("Open Access Plus" <-> "OAP", "Exclusive Provider Organization" <-> "EPO");
//  - words run together ("Local Plus" <-> "LocalPlus");
//  - carrier names, plan words ("plan", "network", "HDHP", amounts) carry no signal and are ignored;
//  - "national" and state names are weak words: they barely count either way, but break ties
//    in favour of national networks, then the one with more provider groups.

export interface ProductOption {
  product: string;
  providerGroups: number;
}

export interface RankedProduct extends ProductOption {
  /** 0 (no shared words) to 1 (same words). */
  score: number;
  national: boolean;
}

const CARRIER_WORDS = new Set(['cigna', 'aetna', 'uhc', 'unitedhealthcare', 'united', 'healthcare', 'anthem', 'blue', 'cross', 'shield', 'bcbs', 'bcbsm', 'bcbst', 'highmark', 'regence', 'premera', 'carefirst']);
const STOP_WORDS = new Set([
  'the', 'of', 'and', 'a', 'an', 'for', 'with', 'by', 'in', 'to', 'plan', 'plans', 'network', 'networks', 'health', 'insurance', 'company',
  'inc', 'co', 'corp', 'llc', 'medical', 'benefits', 'benefit', 'coverage', 'option', 'options', 'hdhp', 'hsa', 'hra', 'deductible', 'high',
  'qualified', 'cdhp', 'consumer', 'driven', 'gold', 'silver', 'bronze', 'platinum', 'base', 'buy', 'up', 'employee', 'group',
  'copay', 'coinsurance', 'in', 'only', 'tier', 'standard', 'value', 'basic', 'core',
]);
const STATES = [
  'alabama', 'alaska', 'arizona', 'arkansas', 'california', 'colorado', 'connecticut', 'delaware', 'florida', 'georgia', 'hawaii', 'idaho',
  'illinois', 'indiana', 'iowa', 'kansas', 'kentucky', 'louisiana', 'maine', 'maryland', 'massachusetts', 'michigan', 'minnesota',
  'mississippi', 'missouri', 'montana', 'nebraska', 'nevada', 'hampshire', 'jersey', 'mexico', 'york', 'carolina', 'dakota', 'ohio',
  'oklahoma', 'oregon', 'pennsylvania', 'rhode', 'island', 'tennessee', 'texas', 'utah', 'vermont', 'virginia', 'washington', 'wisconsin',
  'wyoming', 'new', 'north', 'south', 'west', 'district', 'columbia',
];
const WEAK_WORDS = new Set(['national', 'nationwide', 'seamless', ...STATES]);
const WEAK_WEIGHT = 0.2;

/** Lower-case word list with carrier and stop words removed (numbers dropped, roman numerals kept). */
export function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[’']/g, '')
    .split(/[^a-z0-9]+/)
    .filter((w) => w && !/^\d+$/.test(w) && !CARRIER_WORDS.has(w) && !STOP_WORDS.has(w));
}

/** Everything a word list can stand for: the words, initialisms of runs of 2-5 words, and adjacent pairs run together. */
function forms(words: string[]): Set<string> {
  const out = new Set(words);
  for (let i = 0; i < words.length; i++) {
    for (let n = 2; n <= 5 && i + n <= words.length; n++) {
      const run = words.slice(i, i + n);
      out.add(run.map((w) => w[0]).join(''));
      if (n === 2) out.add(run.join(''));
    }
  }
  return out;
}

const weight = (w: string) => (WEAK_WORDS.has(w) ? WEAK_WEIGHT : 1);

/** Share (by weight) of `words` covered by `other`'s forms; a word also counts when it is an initialism or a run-together of `other` words. */
function coverage(words: string[], otherForms: Set<string>, otherWords: string[]): number {
  if (words.length === 0) return 0;
  // Words of this side that, together, spell an initialism or a run-together word of the other side.
  const covered = new Array(words.length).fill(false);
  words.forEach((w, i) => {
    if (otherForms.has(w)) covered[i] = true;
  });
  for (let i = 0; i < words.length; i++) {
    for (let n = 2; n <= 5 && i + n <= words.length; n++) {
      const run = words.slice(i, i + n);
      const ini = run.map((w) => w[0]).join('');
      const joined = run.join('');
      if (otherWords.includes(ini) || otherWords.includes(joined)) for (let k = i; k < i + n; k++) covered[k] = true;
    }
  }
  const total = words.reduce((s, w) => s + weight(w), 0);
  const got = words.reduce((s, w, i) => s + (covered[i] ? weight(w) : 0), 0);
  return total > 0 ? got / total : 0;
}

/** Similarity of the plan's network text to one product label, 0..1. */
export function matchScore(planText: string, product: string): number {
  const a = tokens(planText);
  const b = tokens(product);
  if (a.length === 0 || b.length === 0) return 0;
  const strongA = a.filter((w) => !WEAK_WORDS.has(w));
  const strongB = b.filter((w) => !WEAK_WORDS.has(w));
  if (strongA.length === 0 || strongB.length === 0) return 0;
  const productSide = coverage(b, forms(a), a);
  const planSide = coverage(a, forms(b), b);
  if (productSide === 0 && planSide === 0) return 0;
  return 0.6 * productSide + 0.4 * planSide;
}

const isNational = (product: string) => /\bnational\b|\bnationwide\b/i.test(product);

/** Products ranked best first: score, then national networks, then more provider groups, then label. */
export function rankProducts(planText: string, products: readonly ProductOption[]): RankedProduct[] {
  return products
    .map((p) => ({ ...p, score: matchScore(planText, p.product), national: isNational(p.product) }))
    .sort(
      (x, y) =>
        y.score - x.score ||
        Number(y.national) - Number(x.national) ||
        y.providerGroups - x.providerGroups ||
        x.product.localeCompare(y.product)
    );
}

/** The text of a plan used for matching: its network line when it has one, else its name. */
export function planNetworkText(plan: { network?: string; name: string }): string {
  return plan.network?.trim() || plan.name;
}
