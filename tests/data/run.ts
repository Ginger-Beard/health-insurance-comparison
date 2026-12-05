// Data-refresh checks: the tax-year registry, the survey table registries and their shipped cells,
// freshness notices, data/sources.json shape,
// the generated README table and the freshness script. Plain tsx script like the others:
// prints PASS/FAIL, exits non-zero on failure.

import * as fs from 'node:fs';
import * as path from 'node:path';
import { TAX_YEARS, taxDataFor } from '../../data/tax';
import { TREND_RELEASES, TREND_TABLES } from '../../data/trend';
import { acaOopLimitsFor, taxLimitsFor } from '../../lib/tax';
import { COST_SHARING_LIMITS, COST_SHARING_YEARS } from '../../data/costSharing';
import { dataFreshness, freshnessLine, trendFreshness } from '../../lib/freshness';
import { estimateRates, headOfHouseholdFallbacks, headOfHouseholdUnconfirmed } from '../../lib/tax';
import { PROFILE_TABLES, PROFILE_TABLE_YEARS } from '../../data/profiles';
import { PRICE_TABLES, PRICE_TABLE_YEARS, priceTableFor } from '../../data/prices';
import { UTILIZATION_TABLES, UTILIZATION_TABLE_YEARS, utilizationTableFor } from '../../data/utilization';
import { surveyPriceBook } from '../../lib/priceBasis';
import { baselineEvents } from '../../lib/riskBlocks';
import { PRICE_KEYS } from '../../lib/schema';
import { CENSUS_REGIONS, pickYear } from '../../lib/surveyTables';
import { readLatestTax, renderStateSources, renderTable, updateReadme } from '../../scripts/sources-table.mjs';
import { check as freshnessCheck } from '../../scripts/check-data-freshness.mjs';

const root = path.join(__dirname, '../..');
let passed = 0;
let failed = 0;
function ok(name: string, cond: boolean, detail = ''): void {
  if (cond) {
    passed++;
    console.log(`  PASS  ${name}`);
  } else {
    failed++;
    console.log(`  FAIL  ${name} ${detail}`);
  }
}
const eq = (name: string, a: unknown, b: unknown) => ok(name, JSON.stringify(a) === JSON.stringify(b), `got ${JSON.stringify(a)}, expected ${JSON.stringify(b)}`);

console.log('\n== Tax data registry (data/tax/index.ts) ==');
{
  const files = fs.readdirSync(path.join(root, 'data/tax')).filter((f) => /^\d{4}\.json$/.test(f)).map((f) => Number(f.slice(0, 4))).sort();
  eq('every data/tax/<year>.json file is registered', [...TAX_YEARS], files);
  for (const y of TAX_YEARS) eq(`${y}.json taxYear matches its file name`, taxDataFor(y).data.taxYear, y);

  const earliest = TAX_YEARS[0];
  const latest = TAX_YEARS[TAX_YEARS.length - 1];
  const exact = taxDataFor(latest);
  ok('exact year: exact true, usedYear is the year', exact.exact && exact.usedYear === latest);
  const future = taxDataFor(latest + 1);
  ok('future plan year falls back to the latest earlier file', !future.exact && future.usedYear === latest && future.data === exact.data);
  const past = taxDataFor(earliest - 1);
  ok('plan year before every file uses the earliest', !past.exact && past.usedYear === earliest);
  eq('estimateRates uses the file chosen for the plan year (same data for a future year)', estimateRates({ income: 100000, filingStatus: 'single', state: 'CA', planYear: latest + 1 }), estimateRates({ income: 100000, filingStatus: 'single', state: 'CA', planYear: latest }));
}

console.log('\n== ACA cost-sharing limit (data/costSharing/limits.json) ==');
{
  for (const y of COST_SHARING_YEARS) {
    const b = COST_SHARING_LIMITS[y];
    ok(`${y}: source on cms.gov, verified, read date in the note`, /^https:\/\/www\.cms\.gov\//.test(b.source) && b.verified === true && /Read on \d{4}-\d{2}-\d{2}/.test(b.note));
    ok(`${y}: other than self-only = 2 x self-only, positive whole dollars`, Number.isInteger(b.selfOnly) && b.selfOnly > 0 && b.otherThanSelfOnly === 2 * b.selfOnly);
    ok(`${y}: ACA limit is at least the HSA plan out-of-pocket limit of that year's tax file`, b.selfOnly >= taxDataFor(y).data.hsa.hdhpMaxOopSelfOnly || taxDataFor(y).usedYear !== y);
  }
  // CMS guidance per year (read 2026-12-04; 2027 on 2026-12-03): 2024 9,450 / 18,900; 2025 9,200 /
  // 18,400; 2026 10,600 / 21,200 (CMS-9884-F); 2027 12,000 / 24,000.
  eq('bundled years', [...COST_SHARING_YEARS], [2024, 2025, 2026, 2027]);
  eq('figures per year', COST_SHARING_YEARS.map((y) => [COST_SHARING_LIMITS[y].selfOnly, COST_SHARING_LIMITS[y].otherThanSelfOnly]), [[9450, 18900], [9200, 18400], [10600, 21200], [12000, 24000]]);
  eq('acaOopLimitsFor(2027)', acaOopLimitsFor(2027), { selfOnly: 12000, otherThanSelfOnly: 24000, year: 2027, exact: true });
  eq('acaOopLimitsFor(2025)', acaOopLimitsFor(2025), { selfOnly: 9200, otherThanSelfOnly: 18400, year: 2025, exact: true });
  eq('a later plan year uses the last bundled year', acaOopLimitsFor(2029), { selfOnly: 12000, otherThanSelfOnly: 24000, year: 2027, exact: false });
  eq('a plan year before every figure uses the first bundled year', acaOopLimitsFor(2020), { selfOnly: 9450, otherThanSelfOnly: 18900, year: 2024, exact: false });
  eq('no plan year: the newest figure', acaOopLimitsFor().selfOnly, 12000);
  eq('taxLimitsFor exposes it', [taxLimitsFor(2027).acaMaxOopSelfOnly, taxLimitsFor(2026).acaMaxOopSelfOnly], [12000, 10600]);
  ok('the 2027 tax file no longer carries its own copy (one source of truth)', !('costSharing' in (taxDataFor(2027).data as unknown as Record<string, unknown>)));
}

console.log('\n== Medical trend tables (data/trend) ==');
{
  const files = fs.readdirSync(path.join(root, 'data/trend')).filter((f) => /^\d{4}\.json$/.test(f)).map((f) => Number(f.slice(0, 4))).sort();
  eq('every data/trend/<release>.json is registered', [...TREND_RELEASES], files);
  for (const r of TREND_RELEASES) {
    const t = TREND_TABLES[r];
    eq(`trend ${r}: release matches the file name`, t.release, String(r));
    ok(`trend ${r}: header (CMS publisher, https url, access date, attribution, year range)`, /Centers for Medicare & Medicaid Services/.test(t.publisher) && /^https:\/\//.test(t.url) && /^\d{4}-\d{2}-\d{2}$/.test(t.accessed) && t.attribution.startsWith('Source: Centers for Medicare & Medicaid Services') && t.firstProjectedYear === t.lastActualYear + 1 && t.lastProjectedYear > t.firstProjectedYear);
    const cats = ['hospital', 'physicianClinical', 'otherProfessional', 'prescriptionDrugs'] as const;
    const years = Object.keys(t.enrollment.millions);
    ok(`trend ${r}: per-enrollee levels = spending (billions) / enrollment (millions) x 1000, to the cent`, cats.every((c) => years.every((y) => Math.abs(t.perEnrollee[c][y] - (t.spendingBillions[c][y] / t.enrollment.millions[y]) * 1000) <= 0.006)));
    ok(`trend ${r}: overall level = sum of the four groups (to the cent)`, years.every((y) => Math.abs(t.perEnrollee.overall[y] - (cats.reduce((a, c) => a + t.spendingBillions[c][y], 0) / t.enrollment.millions[y]) * 1000) <= 0.006));
    // The stated factors are written from the unrounded levels to 4 decimals; recomputed from the
    // levels as rounded to the cent they agree within half a unit of the 4th decimal plus the cent
    // rounding (about 0.00001).
    const base = String(t.factorsFromBaseYear.baseYear);
    const all = (Object.keys(t.factorsFromBaseYear.factors) as (keyof typeof t.factorsFromBaseYear.factors)[]).flatMap((c) => Object.entries(t.factorsFromBaseYear.factors[c]).map(([y, f]) => ({ c, y, f, re: t.perEnrollee[c][y] / t.perEnrollee[c][base] })));
    ok(`trend ${r}: every stated factor equals the one recomputed from its own levels`, all.length > 0 && all.every((x) => Math.abs(x.f - x.re) < 6e-5), all.filter((x) => Math.abs(x.f - x.re) >= 6e-5).map((x) => `${x.c} ${x.y}`).join(','));
    ok(`trend ${r}: price-index levels positive for every year and group`, (['hospital', 'physicianClinical', 'otherProfessional', 'prescriptionDrugs', 'overall'] as const).every((c) => years.every((y) => t.priceIndex.levels[c][y] > 0)));
  }
}

console.log('\n== dataFreshness (lib/freshness.ts) ==');
{
  const d = taxDataFor(2027).data;
  const states = Object.values(d.states);
  const older = states.filter((s) => s.year < d.federal.year).length;
  // Head-of-household fallbacks not confirmed count as unconfirmed figures.
  const unconfirmed = states.filter((s) => Object.values(s.confidence).includes('unconfirmed') || headOfHouseholdUnconfirmed(s, 'headOfHousehold').length > 0).length;
  // asOf is 2026-11-22: not yet 12 months old on 2027-11-21, 12 months on 2027-11-22.
  const fresh = dataFreshness(2027, '2026-12-01');
  ok('matching plan year: no "using" notice', !fresh.some((n) => n.startsWith('Using ')));
  ok(`counts older-year state entries (${older})`, fresh.some((n) => n.startsWith(`${older} of ${states.length} state entries are from an earlier year`)));
  ok(`counts state entries with unconfirmed figures (${unconfirmed})`, unconfirmed > 0 && fresh.some((n) => n.startsWith(`${unconfirmed} of ${states.length} state entries include figures not confirmed from the state's own publication`)));
  ok('no "no bundled figures" notice any more', !fresh.some((n) => /no bundled figures/.test(n)));
  ok('every state source is an https URL', states.every((s) => /^https:\/\//.test(s.source)));
  ok('asOf under 12 months: no age notice', !fresh.some((n) => /gathered on/.test(n)) && !dataFreshness(2027, '2027-11-21').some((n) => /gathered on/.test(n)));
  ok('asOf 12 months old: age notice', dataFreshness(2027, '2027-11-22').some((n) => /gathered on 2026-11-22, about 12 months ago/.test(n)));
  eq('plan year 2028 uses 2027 figures: first notice', dataFreshness(2028, '2026-12-01')[0], 'Using 2027 tax figures for a 2028 plan year.');
  ok('freshnessLine joins the notices', freshnessLine(2028, '2026-12-01').startsWith('Tax data: Using 2027 tax figures for a 2028 plan year.'));
  // Trend release 2026 (published 2026-06, projections to 2034).
  eq('trend: 2027 plan year in December 2026, nothing to say', trendFreshness(2027, '2026-12-03'), []);
  eq('trend: plan year after 2034 holds the 2034 level', trendFreshness(2036, '2026-12-03'), ['The 2026 CMS projections end in 2034, so medical costs are held at 2034 levels for a 2036 plan year.']);
  ok('trend: 17 months after June 2026 no age notice, 18 months a notice', trendFreshness(2027, '2027-11-30').length === 0 && /published in 2026-06, about 18 months ago/.test(trendFreshness(2027, '2027-12-01').join(' ')));
}

console.log('\n== State tax entries (data/tax/<year>.json) ==');
{
  const JURISDICTIONS = 'AK AL AR AZ CA CO CT DC DE FL GA HI IA ID IL IN KS KY LA MA MD ME MI MN MO MS MT NC ND NE NH NJ NM NV NY OH OK OR PA RI SC SD TN TX UT VA VT WA WI WV WY'.split(' ');
  const GROUPS = ['rates', 'standardDeduction', 'hsa', 'premiums', 'fsa'];
  const FLAGS = ['hsaContributionsDeductible', 'payrollDeductionsPreTax', 'fsaPreTax'] as const;
  const https = (u: unknown) => typeof u === 'string' && /^https:\/\/[^\s]+$/.test(u);
  for (const y of TAX_YEARS) {
    const d = taxDataFor(y).data;
    const fed = d.federal.standardDeduction;
    eq(`${y}: all 50 states and DC present, nothing else`, Object.keys(d.states).sort(), [...JURISDICTIONS].sort());
    for (const [code, s] of Object.entries(d.states)) {
      const tag = `${y} ${code}`;
      const problems: string[] = [];
      const need = (cond: boolean, what: string) => {
        if (!cond) problems.push(what);
      };
      need(['none', 'flat', 'graduated'].includes(s.type), `type ${s.type} (no "unavailable" entries)`);
      need(Number.isInteger(s.year) && s.year >= 2024 && s.year <= d.taxYear, 'year');
      // Confidence per field group.
      need(!!s.confidence && GROUPS.every((g) => ['state', 'unconfirmed', 'n/a'].includes((s.confidence as Record<string, string>)[g])), 'confidence for every group');
      need(s.confidence?.rates !== 'n/a', 'rates confidence is state or unconfirmed');
      need(s.verified === (s.confidence?.rates === 'state'), 'verified = rates confirmed');
      need(!s.confidenceDetail || Object.keys(s.confidenceDetail).every((g) => s.confidence[g as keyof typeof s.confidence] === 'unconfirmed'), 'confidenceDetail only for unconfirmed groups');
      // Rates.
      const checkSched = (b: { upTo: number | null; rate: number }[] | undefined, label: string) => {
        need(Array.isArray(b) && b.length > 0, `${label} present`);
        if (!Array.isArray(b)) return;
        need(b[b.length - 1].upTo === null, `${label} ends open`);
        need(b.slice(0, -1).every((x, i) => typeof x.upTo === 'number' && x.upTo > (i === 0 ? 0 : (b[i - 1].upTo as number))), `${label} ascending`);
        need(b.every((x) => x.rate >= 0 && x.rate <= 0.15), `${label} rates 0-15%`);
      };
      if (s.type === 'flat') {
        need(typeof s.flatRate === 'number' && s.flatRate > 0 && s.flatRate <= 0.15 && s.brackets === null, 'flat rate 0-15%, no brackets');
      } else if (s.type === 'graduated') {
        need(s.flatRate === null && !!s.brackets, 'graduated: brackets, no flat rate');
        if (s.brackets) {
          checkSched(s.brackets.single, 'single brackets');
          checkSched(s.brackets.marriedJoint, 'joint brackets');
          if (s.brackets.headOfHousehold) checkSched(s.brackets.headOfHousehold, 'head-of-household brackets');
        }
      } else {
        need(s.flatRate === null && s.brackets === null && s.standardDeduction === null && s.personalExemption === null && s.deductionKind === 'none', 'no-tax state carries no figures');
        need(['standardDeduction', 'hsa', 'premiums', 'fsa'].every((g) => (s.confidence as Record<string, string>)[g] === 'n/a'), 'no-tax state: flag and deduction groups n/a');
      }
      // Flags: boolean where wages are taxed; null (with confidence n/a as the reason) only where they are not.
      for (const f of FLAGS) {
        if (s.type === 'none') need(s[f] === null, `${f} null for a no-tax state`);
        else need(typeof s[f] === 'boolean', `${f} boolean`);
      }
      // Deduction kind.
      const pe = s.personalExemption;
      if (s.deductionKind === 'standard') need(!!s.standardDeduction && s.standardDeduction.single >= 0 && s.standardDeduction.marriedJoint >= 0, 'standard deduction present');
      else if (s.deductionKind === 'federal') need(!!s.standardDeduction && s.standardDeduction.single === fed.single && s.standardDeduction.marriedJoint === fed.marriedJoint, 'federal-kind deduction matches the federal amounts');
      else if (s.deductionKind === 'personalExemption') need(!s.standardDeduction && !!pe, 'personal-exemption kind: exemption only');
      else need(s.deductionKind === 'none' && !s.standardDeduction && !pe, 'deduction kind');
      if (pe) need(pe.single >= 0 && pe.marriedJoint >= 0 && (pe.perDependent === null || pe.perDependent >= 0) && !!pe.note, 'personal exemption fields');
      // Head of household fallback named whenever a block lacks its own figure.
      const lacksHoh = [s.brackets, s.standardDeduction, pe].some((b) => b && b.headOfHousehold === undefined);
      need(lacksHoh ? s.headOfHouseholdUses === 'single' || s.headOfHouseholdUses === 'marriedJoint' : s.headOfHouseholdUses === null, 'headOfHouseholdUses set exactly when needed');
      // Head-of-household confidence: present exactly when a graduated schedule or a by-status
      // deduction/exemption falls back; a falling-back group is 'unconfirmed', or 'state' only with
      // sameForAllStatuses naming one of the entry's sources; a group that does not fall back is 'n/a'.
      const fallbacks = headOfHouseholdFallbacks(s);
      const hc = s.headOfHouseholdConfidence;
      need(fallbacks.length > 0 ? !!hc : hc === undefined, 'headOfHouseholdConfidence present exactly when head of household falls back');
      if (hc) {
        need(Object.keys(hc).sort().join() === 'note,rates,sameForAllStatuses,standardDeduction', 'headOfHouseholdConfidence keys');
        for (const g of ['rates', 'standardDeduction'] as const) {
          if (fallbacks.includes(g)) need(hc[g] === 'unconfirmed' || (hc[g] === 'state' && !!hc.sameForAllStatuses && s.sources.some((x) => x.url === hc.sameForAllStatuses)), `head-of-household ${g}: unconfirmed, or state with a recorded all-statuses source`);
          else need(hc[g] === 'n/a', `head-of-household ${g}: n/a when it does not fall back`);
        }
        need(hc.sameForAllStatuses === null || https(hc.sameForAllStatuses), 'sameForAllStatuses is null or a URL');
        need(/^Head-of-household filers: /.test(hc.note) && hc.note.includes('not confirmed') === [hc.rates, hc.standardDeduction].includes('unconfirmed'), 'head-of-household note says what is not confirmed');
      }
      // Provenance and labels.
      need(Array.isArray(s.sources) && s.sources.length > 0 && s.sources.every((x) => https(x.url) && !!x.publisher && !!x.what && /^\d{4}-\d{2}-\d{2}$/.test(x.accessed)), 'sources with url, publisher, what, accessed');
      need(s.source === s.sources?.[0]?.url, 'source = first source');
      need(!!s.authority && !!s.userNote && !!s.note, 'authority, userNote, note');
      need(s.agencyUrl === null || https(s.agencyUrl), 'agency link is https');
      need(typeof s.localIncomeTax === 'boolean' && (s.localIncomeTaxNote === null || typeof s.localIncomeTaxNote === 'string'), 'local tax fields');
      need(!s.localIncomeTax || !!s.localIncomeTaxNote, 'a state with local wage taxes explains them');
      ok(`${tag}: entry is well formed`, problems.length === 0, problems.join('; '));
    }
    const co = d.states.CO;
    if (y === 2027) {
      ok('2027 CO: rates unconfirmed, userNote names the reported change and the 4.4% flat rate', co.confidence.rates === 'unconfirmed' && /confirmed with the state/.test(co.userNote) && /4\.4%/.test(co.userNote));
      ok('2027: no unavailable entries', Object.values(d.states).every((s) => (s.type as string) !== 'unavailable'));
      // No source saying every filing status shares a figure has been read for any state (2026-12-04).
      const hohStates = Object.entries(d.states).filter(([, s]) => s.headOfHouseholdConfidence).map(([c]) => c);
      eq('2027: head-of-household fallbacks (all unconfirmed)', hohStates, ['AL', 'CA', 'DC', 'HI', 'ID', 'KY', 'MS', 'NY', 'OH', 'RI', 'SC', 'VA', 'VT', 'WI', 'WV']);
      ok('2027: no head-of-household fallback marked confirmed', hohStates.every((c) => !d.states[c].headOfHouseholdConfidence!.sameForAllStatuses && headOfHouseholdUnconfirmed(d.states[c], 'headOfHousehold').length > 0));
      ok('2027 CA: head-of-household brackets bundled; only the deduction falls back', !!d.states.CA.brackets?.headOfHousehold && headOfHouseholdFallbacks(d.states.CA).join() === 'standardDeduction');
      const counts = GROUPS.map((g) => `${g}: ${['state', 'unconfirmed', 'n/a'].map((c) => Object.values(d.states).filter((s) => (s.confidence as Record<string, string>)[g] === c).length).join('/')}`);
      console.log(`  (confidence state/unconfirmed/n-a per group: ${counts.join('; ')})`);
    }
  }
}

console.log('\n== data/sources.json ==');
const sourcesDoc = JSON.parse(fs.readFileSync(path.join(root, 'data/sources.json'), 'utf8'));
{
  const list: Record<string, unknown>[] = sourcesDoc.sources;
  const keys = ['id', 'status', 'feeds', 'publisher', 'title', 'url', 'dataYearInUse', 'lastChecked', 'expectedRelease', 'licence', 'refresh', 'notes', 'policy', 'attributionText', 'termsUrl', 'termsCheckedOn'];
  const linkOk = (u: unknown) => typeof u === 'string' && (/^https:\/\//.test(u) || (!u.includes('..') && fs.existsSync(path.join(root, u))));
  ok('has sources', Array.isArray(list) && list.length >= 9);
  const ids = new Set<string>();
  for (const s of list) {
    const id = String(s.id);
    ok(`${id}: exactly the expected keys`, JSON.stringify(Object.keys(s).sort()) === JSON.stringify([...keys].sort()), Object.keys(s).join(','));
    ok(`${id}: id is unique, kebab-case`, /^[a-z0-9-]+$/.test(id) && !ids.has(id));
    ids.add(id);
    ok(`${id}: status`, s.status === 'active' || s.status === 'pending');
    ok(`${id}: refresh`, ['script', 'read', 'manual'].includes(s.refresh as string));
    ok(`${id}: feeds and title are text`, typeof s.feeds === 'string' && !!s.feeds && typeof s.title === 'string' && !!s.title);
    ok(`${id}: url is an https URL or an existing repository file (every README row links somewhere)`, linkOk(s.url));
    ok(`${id}: policy is one of the four classes`, ['ship-and-fetch', 'ship-download-by-hand', 'primary-publication-person-read', 'not-used'].includes(s.policy as string));
    ok(`${id}: termsUrl is an https URL or repository file, checked on an ISO date`, linkOk(s.termsUrl) && /^\d{4}-\d{2}-\d{2}$/.test(String(s.termsCheckedOn)));
    ok(`${id}: attributionText is text`, typeof s.attributionText === 'string' && !!s.attributionText);
    ok(`${id}: lastChecked is an ISO date or null`, s.lastChecked === null || /^\d{4}-\d{2}-\d{2}$/.test(String(s.lastChecked)));
    ok(`${id}: dataYearInUse is a year or null`, s.dataYearInUse === null || (Number.isInteger(s.dataYearInUse) && (s.dataYearInUse as number) > 2000));
    if (s.status === 'active') ok(`${id}: active entries have a lastChecked date and a licence`, !!s.lastChecked && !!s.licence);
  }
  const list2 = sourcesDoc.sources as { id: string }[];
  for (const need of ['federal-brackets-standard-deduction', 'social-security-wage-base', 'medicare-rates-thresholds', 'hsa-limits-hdhp-thresholds', 'health-fsa-limit', 'state-income-tax-schedules', 'hsa-state-conformity', 'emergency-visit-rates']) {
    ok(`registry has ${need}`, list2.some((s) => s.id === need));
  }
  // The two former "pending" placeholders were replaced by the MEPS tables now shipped.
  const all = sourcesDoc.sources as { id: string; status: string; feeds: string; dataYearInUse: number | null; attributionText: string; policy: string }[];
  ok('pending price/utilization placeholders are gone', !all.some((s) => /^(assumed-prices|utilization-rates)$/.test(s.id)));
  for (const id of ['meps-prices', 'meps-utilization', 'meps-profiles']) {
    const s = all.find((x) => x.id === id);
    ok(`${id}: active, MEPS 2024, download by hand, with the AHRQ citation and "computed by this project"`, !!s && s.status === 'active' && s.dataYearInUse === 2024 && s.policy === 'ship-download-by-hand' && s.attributionText.startsWith('Source: Agency for Healthcare Research and Quality, Medical Expenditure Panel Survey (MEPS)') && s.attributionText.endsWith('Estimates computed by this project from MEPS public-use data.'));
  }
  const trend = all.find((s) => s.id === 'medical-price-inflation');
  ok('medical-price-inflation: active, 2026 release, download by hand, CMS attribution', !!trend && trend.status === 'active' && trend.dataYearInUse === 2026 && trend.policy === 'ship-download-by-hand' && trend.attributionText.startsWith('Source: Centers for Medicare & Medicaid Services'));
}

console.log('\n== Survey tables (data/prices, data/utilization) ==');
{
  const isSupp = (c: unknown) => typeof c === 'object' && c !== null && 'suppressed' in c;
  const priceFiles = fs.readdirSync(path.join(root, 'data/prices')).filter((f) => /^\d{4}\.json$/.test(f)).map((f) => Number(f.slice(0, 4))).sort();
  const utilFiles = fs.readdirSync(path.join(root, 'data/utilization')).filter((f) => /^\d{4}\.json$/.test(f)).map((f) => Number(f.slice(0, 4))).sort();
  eq('every data/prices/<year>.json is registered', [...PRICE_TABLE_YEARS], priceFiles);
  eq('every data/utilization/<year>.json is registered', [...UTILIZATION_TABLE_YEARS], utilFiles);
  const profileFiles = fs.readdirSync(path.join(root, 'data/profiles')).filter((f) => /^\d{4}\.json$/.test(f)).map((f) => Number(f.slice(0, 4))).sort();
  eq('every data/profiles/<year>.json is registered', [...PROFILE_TABLE_YEARS], profileFiles);
  for (const y of PROFILE_TABLE_YEARS) eq(`profiles ${y}.json dataYear matches its name`, PROFILE_TABLES[y].dataYear, y);
  ok('profile tables: every bin has at least 11 people and no identifiers', PROFILE_TABLE_YEARS.every((y) => Object.values(PROFILE_TABLES[y].bands).every((rows) => rows.every((r) => r.n >= 11 && Object.keys(r).every((k) => ['pLo', 'pHi', 'weight', 'n', 'values', 'hospitalStay'].includes(k))))));
  ok('profile tables stay well under 300 KB', PROFILE_TABLE_YEARS.every((y) => fs.statSync(path.join(root, `data/profiles/${y}.json`)).size < 300 * 1024));
  for (const y of PRICE_TABLE_YEARS) eq(`prices ${y}.json dataYear matches its name`, PRICE_TABLES[y].dataYear, y);
  for (const y of UTILIZATION_TABLE_YEARS) eq(`utilization ${y}.json dataYear matches its name`, UTILIZATION_TABLES[y].dataYear, y);
  const latest = PRICE_TABLE_YEARS[PRICE_TABLE_YEARS.length - 1];
  ok('pickYear: a later plan year uses the newest table', priceTableFor(latest + 3) === PRICE_TABLES[latest] && utilizationTableFor(latest + 3) === UTILIZATION_TABLES[latest]);
  ok('pickYear: an earlier plan year uses the earliest table', priceTableFor(PRICE_TABLE_YEARS[0] - 5) === PRICE_TABLES[PRICE_TABLE_YEARS[0]]);
  eq('pickYear: newest at or before', [pickYear([2022, 2024], 2023), pickYear([2022, 2024], 2030), pickYear([2022, 2024], 2001), pickYear([2022, 2024])], [2022, 2024, 2022, 2024]);

  // Every shipped cell: an estimate over at least 60 cases with only the aggregate fields, or a
  // suppressed marker with no numbers. No raw rows, no small cells.
  const PRICE_FIELDS = JSON.stringify(['mean', 'median', 'n', 'p25', 'p75', 'reliability']);
  const RATE_FIELDS = JSON.stringify(['estimate', 'n', 'reliability', 'se']);
  for (const y of PRICE_TABLE_YEARS) {
    const t = PRICE_TABLES[y];
    ok(`prices ${y}: header has data year, population, file ids, download date and the AHRQ citation`, !!t.population && t.fileIds.length >= 6 && /^\d{4}-\d{2}-\d{2}$/.test(t.downloadedOn) && t.citation.startsWith('Source: Agency for Healthcare Research and Quality, Medical Expenditure Panel Survey (MEPS)') && t.computedBy === 'Estimates computed by this project from MEPS public-use data.');
    const cells = Object.values(t.measures).flatMap((m) => [m!.national, ...Object.values(m!.byRegion)]);
    ok(`prices ${y}: every cell is n >= 60 with aggregate fields only, or suppressed with no numbers`, cells.every((c) => (isSupp(c) ? Object.keys(c).length === 1 : JSON.stringify(Object.keys(c).sort()) === PRICE_FIELDS && (c as { n: number }).n >= 60)));
    ok(`prices ${y}: median <= mean wherever both exist`, cells.every((c) => isSupp(c) || (c as { median: number | null }).median === null || (c as { median: number }).median <= (c as { mean: number }).mean));
    // Every sourced key has a national survey figure, and every region gets a survey figure
    // (its own or the national fallback); only the four keys the survey cannot answer are defaults.
    const NO_SURVEY = ['urgentCare', 'labXray', 'rxNonPreferred', 'rxSpecialty'];
    for (const region of [null, ...CENSUS_REGIONS]) {
      const book = surveyPriceBook(t, region);
      const label = region ?? 'national';
      ok(`prices ${y} ${label}: survey for every sourced key, default only where the survey cannot answer`, PRICE_KEYS.every((k) => (NO_SURVEY.includes(k) ? book[k].origin === 'default' : book[k].origin === 'survey')), PRICE_KEYS.filter((k) => book[k].origin !== (NO_SURVEY.includes(k) ? 'default' : 'survey')).join(','));
      ok(`prices ${y} ${label}: typical <= high, all positive`, PRICE_KEYS.every((k) => book[k].typical > 0 && book[k].typical <= book[k].high));
      ok(`prices ${y} ${label}: a regional figure is used only from a regional cell`, PRICE_KEYS.every((k) => !book[k].survey || region !== null || book[k].survey!.scope === 'national'));
    }
  }
  for (const y of UTILIZATION_TABLE_YEARS) {
    const t = UTILIZATION_TABLES[y];
    ok(`utilization ${y}: header has the AHRQ citation and download date`, t.citation.endsWith('Estimates computed by this project from MEPS public-use data.') && /^\d{4}-\d{2}-\d{2}$/.test(t.downloadedOn));
    const cells = Object.values(t.bands).flatMap((b) => Object.values(b).flatMap((m) => [m!.national, ...Object.values(m!.byRegion)]));
    ok(`utilization ${y}: every cell is n >= 60 with aggregate fields only, or suppressed with no numbers`, cells.every((c) => (isSupp(c) ? Object.keys(c).length === 1 : JSON.stringify(Object.keys(c).sort()) === RATE_FIELDS && (c as { n: number }).n >= 60)));
    // Every odds figure the app uses is present nationally or explicitly falls back to the child band.
    for (const band of ['infant', 'child', 'adult'] as const) {
      for (const m of ['primaryCareSickVisits', 'erVisitsNotAdmitted', 'shareWithNonChildbirthStay'] as const) {
        const own = t.bands[band][m]?.national;
        const childOk = band === 'infant' && !isSupp(t.bands.child[m]?.national);
        ok(`utilization ${y}: ${band} ${m} present or falls back to the child figure`, (!!own && !isSupp(own)) || childOk);
      }
    }
    ok(`utilization ${y}: adult outpatient surgery present`, !isSupp(t.bands.adult.shareWithOutpatientSurgery?.national));
    ok(`utilization ${y}: nights per stay present`, !isSupp(t.stays.nightsPerNonChildbirthStay));
    ok(`utilization ${y}: every baseline event except urgent care is a survey figure for every band`, (['infant', 'child', 'adult'] as const).every((b) => baselineEvents(b, t).every((e) => (e.key === 'urgent' ? e.source?.kind === 'default' : e.source?.kind === 'survey'))));
  }
}

console.log('\n== README data sources table ==');
{
  const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
  let upToDate = false;
  try {
    upToDate = updateReadme(readme, sourcesDoc.sources) === readme;
  } catch (e) {
    console.log(String(e));
  }
  ok('README table matches data/sources.json (fix: npm run docs:sources)', upToDate);
  ok('table has one row per source', renderTable(sourcesDoc.sources).split('\n').length === sourcesDoc.sources.length + 2);
  ok('docs/STATE_TAX_SOURCES.md matches the tax data (fix: npm run docs:sources)', fs.readFileSync(path.join(root, 'docs/STATE_TAX_SOURCES.md'), 'utf8') === renderStateSources(readLatestTax()));
}

console.log('\n== scripts/check-data-freshness.mjs ==');
{
  const src = sourcesDoc.sources;
  const d = (s: string) => new Date(`${s}T00:00:00Z`);
  eq('November with the upcoming year present: no problems', freshnessCheck(d('2026-11-22'), [2027], src), []);
  ok('November without the upcoming year: problem', freshnessCheck(d('2026-11-22'), [2026], src).some((p: string) => /No data\/tax\/2027\.json/.test(p)));
  ok('January needs the current year', freshnessCheck(d('2027-01-15'), [2026], src).some((p: string) => /No data\/tax\/2027\.json/.test(p)));
  eq('outside the window (June) a missing next year is fine', freshnessCheck(d('2027-06-15'), [2027], src.map((s: object) => ({ ...s, lastChecked: '2027-01-01' }))), []);
  ok('a source older than 14 months is flagged', freshnessCheck(d('2028-02-01'), [2027, 2028], src).some((p: string) => /last checked 2026-11-22, more than 14 months/.test(p)));
  ok('13 months old is not flagged', !freshnessCheck(d('2027-12-22'), [2027, 2028], src).some((p: string) => /more than 14 months/.test(p)));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed > 0 ? 1 : 0);
