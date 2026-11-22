// Deterministic data freshness check (no network, no AI; it only reads the repository and reports staleness).
// Run by .github/workflows/data-check.yml. The refresh itself is a local task (docs/DATA_REFRESH.md).
// Exits 1, and writes a job summary when GITHUB_STEP_SUMMARY is set, when:
//   - between October 1 and January 31 there is no data/tax/<upcoming year>.json, or
//   - any data/sources.json entry (not pending) has a lastChecked older than 14 months.
// "Upcoming year" is the next calendar year in Oct-Dec and the current year in January.
// Pass a date to test: node scripts/check-data-freshness.mjs 2026-11-22

import { appendFileSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

export function check(today, taxYears, sources) {
  const problems = [];
  const month = today.getUTCMonth() + 1;
  if (month >= 10 || month === 1) {
    const upcoming = month >= 10 ? today.getUTCFullYear() + 1 : today.getUTCFullYear();
    if (!taxYears.includes(upcoming)) {
      problems.push(`No data/tax/${upcoming}.json yet (checked ${today.toISOString().slice(0, 10)}; the window is October 1 to January 31). Run the yearly refresh in docs/DATA_REFRESH.md.`);
    }
  }
  const cutoff = new Date(today);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - 14);
  for (const s of sources) {
    if (s.status === 'pending' || !s.lastChecked) continue;
    if (new Date(`${s.lastChecked}T00:00:00Z`) < cutoff) {
      problems.push(`Source "${s.id}" was last checked ${s.lastChecked}, more than 14 months ago.`);
    }
  }
  return problems;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const today = process.argv[2] ? new Date(`${process.argv[2]}T00:00:00Z`) : new Date();
  const taxYears = readdirSync(join(root, 'data/tax'))
    .map((f) => /^(\d{4})\.json$/.exec(f)?.[1])
    .filter(Boolean)
    .map(Number);
  const sources = JSON.parse(readFileSync(join(root, 'data/sources.json'), 'utf8')).sources;
  const problems = check(today, taxYears, sources);
  const summary = problems.length
    ? `## Data freshness: action needed\n\n${problems.map((p) => `- ${p}`).join('\n')}\n`
    : `## Data freshness: OK\n\nTax files: ${taxYears.sort().join(', ')}. All checked sources are within 14 months.\n`;
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  process.exit(problems.length ? 1 : 0);
}
