// Shared fixtures and helpers for the e2e suite. Only the bundled fictional sample workspace
// and synthetic fixtures are used; nothing here refers to a real employer, insurer or person.

import { test as base, expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import * as fs from 'node:fs';
import * as path from 'node:path';

export { expect };

export const STORAGE_KEY = 'health-plan-compare.workspace.v1';
export const SAMPLE_BANNER = 'Showing the fictional sample plans.';

/** The bundled sample, read straight from the data file (so expectations are not hard-coded). */
export type Json = any; // eslint-disable-line @typescript-eslint/no-explicit-any
export const sampleWorkspace = (): Json => JSON.parse(fs.readFileSync(path.join(__dirname, '../../data/sample-workspace.json'), 'utf8'));

/** The network-price service's host. Never contacted by tests: requests to it are aborted unless a test mocks them. */
export const RATECOMMONS_HOST = 'www.ratecommons.org';
const RATECOMMONS_PATTERN = /^https?:\/\/([^/]*\.)?ratecommons\.org(\/|$)/;

/**
 * Every test fails if the page logs a console error, throws, has a failed request or an HTTP
 * error response (except the one expected 404 for the optional private preset,
 * `/local/workspace.json`), or makes any request that leaves the app's own origin. Tests that
 * deliberately cause such things can set `test.use({ allowIssues: true })`.
 *
 * Unexpected-request guard: only the app's own origin is allowed. The network-price tests (and
 * only they) add the mocked service host with `test.use({ allowedHosts: [RATECOMMONS_HOST] })`
 * and serve it with `page.route`. Any request to the real service is aborted before it leaves
 * the browser, whether a test allowed the host or not, unless that test's own route answers it.
 */
export const test = base.extend<{ issues: string[]; allowIssues: boolean; allowedHosts: string[]; detailed: boolean; detailedFlag: void }>({
  allowIssues: [false, { option: true }],
  allowedHosts: [[], { option: true }],
  /**
   * `test.use({ detailed: true })`: the hidden-by-default detailed estimate is available from the
   * first page load (the localStorage flag is set before any page script runs). The page still
   * opens in the population estimate; `useDetailed` switches.
   */
  detailed: [false, { option: true }],
  detailedFlag: [
    async ({ page, detailed }, use) => {
      if (detailed) await page.addInitScript((k) => window.localStorage.setItem(k, '1'), 'health-plan-compare.detailed');
      await use();
    },
    { auto: true },
  ],
  issues: [
    async ({ page, allowIssues, allowedHosts, baseURL }, use) => {
      const issues: string[] = [];
      const isPreset = (url: string) => /\/local\/workspace\.json(\?|$)/.test(url);
      const ownHost = new URL(baseURL ?? 'http://127.0.0.1:4173').host;
      // Registered first, so a test's own page.route (registered later) takes precedence.
      await page.route(RATECOMMONS_PATTERN, (route) => {
        issues.push(`unmocked request to the price service: ${route.request().method()} ${route.request().url()}`);
        return route.abort('blockedbyclient');
      });
      page.on('request', (r) => {
        const url = r.url();
        if (!/^https?:/.test(url)) return; // data:, blob:
        const host = new URL(url).host;
        if (host !== ownHost && !allowedHosts.includes(host)) issues.push(`unexpected request to ${host}: ${r.method()} ${url}`);
      });
      page.on('console', (m) => {
        if (m.type() !== 'error') return;
        if (isPreset(m.location().url) && /404/.test(m.text())) return;
        issues.push(`console.error: ${m.text()} (${m.location().url})`);
      });
      page.on('pageerror', (e) => issues.push(`pageerror: ${e.message}`));
      page.on('requestfailed', (r) => {
        // A reload or closing the page can cut off the (404) preset probe; that is not a failure.
        if (isPreset(r.url()) && /ERR_ABORTED/.test(r.failure()?.errorText ?? '')) return;
        issues.push(`request failed: ${r.url()} ${r.failure()?.errorText ?? ''}`);
      });
      page.on('response', (r) => {
        if (r.status() >= 400 && !(r.status() === 404 && isPreset(r.url()))) issues.push(`HTTP ${r.status()}: ${r.url()}`);
      });
      await use(issues);
      if (!allowIssues) expect(issues, 'console errors / failed requests').toEqual([]);
    },
    { auto: true },
  ],
});

export const money = (s: string): number => {
  const m = /(−|-)?\$([\d,]+(?:\.\d+)?)/.exec(s);
  if (!m) throw new Error(`no amount in "${s}"`);
  const v = Number(m[2].replace(/,/g, ''));
  return m[1] ? -v : v;
};

/** Open the app and wait until the startup load has finished (the source banner is filled in). */
export async function gotoApp(page: Page, url = '/') {
  await page.goto(url);
  await expect(page.getByRole('heading', { level: 1, name: 'Health Plan Cost Comparison' })).toBeVisible();
  await expect(banner(page)).toHaveText(/\S/);
}

export const banner = (page: Page) => page.getByTestId('workspace-source');

export interface FigureRow {
  name: string;
  typical: number;
  bad: number;
  worst: number;
}

/** The verdict's three figures per plan (typical year, bad year, worst case), lowest average first. */
export async function figureRows(page: Page): Promise<FigureRow[]> {
  const rows = page.getByTestId('figures-row');
  const n = await rows.count();
  const out: FigureRow[] = [];
  for (let i = 0; i < n; i++) {
    const r = rows.nth(i);
    out.push({
      name: (await r.locator('th').innerText()).trim(),
      typical: money(await r.getByTestId('figure-typical').innerText()),
      bad: money(await r.getByTestId('figure-bad').innerText()),
      worst: money(await r.getByTestId('figure-worst').innerText()),
    });
  }
  return out;
}

export const summaryCard = (page: Page) => page.getByTestId('comparison-summary');
export const oddsCard = (page: Page) => page.getByTestId('odds');

/**
 * Open a collapsed section by the start of its toggle's name (no-op when already open). Sections:
 * "Each person’s care", "Taxes and HSA", "Doctors and prescriptions", "Assumed prices (advanced)",
 * "Network prices", "About this estimate", "Care you told us to expect", "All simulated figures",
 * "What might happen", "Enter exact visits and prescriptions".
 */
export async function expand(page: Page, name: string | RegExp) {
  const re = typeof name === 'string' ? new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) : name;
  const button = page.getByRole('button', { name: re }).first();
  await expect(button).toBeVisible();
  if ((await button.getAttribute('aria-expanded')) !== 'true') await button.click();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
}
/** localStorage key that makes the (hidden by default) detailed estimate available; see lib/estimateMode.ts. */
export const DETAILED_FLAG_KEY = 'health-plan-compare.detailed';

/** Make the detailed estimate available for this page from now on (set before any page script runs). */
export async function enableDetailed(page: Page) {
  await page.addInitScript((k) => window.localStorage.setItem(k, '1'), DETAILED_FLAG_KEY);
}

/** Open the app with the detailed estimate available (it stays in the population estimate until switched). */
export async function gotoDetailed(page: Page, url = '/') {
  await enableDetailed(page);
  await gotoApp(page, url);
}

/**
 * The collapsed "Advanced: describe your care in detail" section (the detailed estimate's inputs).
 * It only exists while the detailed estimate is available: if it is missing, this enables it and
 * reloads (after the autosave has caught up, so nothing typed so far is lost).
 */
export async function openAdvanced(page: Page) {
  if ((await page.getByTestId('advanced').count()) === 0) {
    await enableDetailed(page);
    await page.waitForTimeout(700);
    await page.reload();
    await expect(banner(page)).toHaveText(/\S/);
  }
  await expand(page, 'Advanced: describe your care in detail');
}
/** Switch the page to the detailed estimate (through the Advanced section's first control). */
export async function useDetailed(page: Page) {
  await openAdvanced(page);
  const radio = page.getByTestId('estimate-mode').getByRole('radio', { name: 'My care in detail' });
  await radio.click();
  await expect(radio).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('mode-notice')).toBeVisible();
}
export const openCare = async (page: Page) => {
  await openAdvanced(page);
  await expand(page, /^Each person.s care/);
};
export const openOdds = async (page: Page) => {
  await openAdvanced(page);
  await expand(page, 'What might happen');
};
export const openPrices = async (page: Page) => {
  await openAdvanced(page);
  await expand(page, /^Assumed prices/);
};
/** The expected-care controls in the coverage step. */
export const openExpectedCare = (page: Page) => expand(page, 'Does anyone expect more or less care');
export const openExactCare = (page: Page) => expand(page, 'Enter exact visits and prescriptions');
/** Taxes and HSA is an always-visible step now; this only brings it into view. */
export const openTaxes = async (page: Page) => {
  await page.locator('#step-taxes').scrollIntoViewIfNeeded();
};
export const openOptions = (page: Page) => expand(page, 'Doctors and prescriptions');
export const openAbout = (page: Page) => expand(page, 'About this estimate');
export const openNetworkPrices = (page: Page) => expand(page, /^Network prices(?!:)/);

/** The plan card for a plan, by its exact name. */
export const planCard = (page: Page, name: string) =>
  page.getByTestId('plan-card').filter({ has: page.getByRole('heading', { level: 3, name, exact: true }) });

export interface SimRow {
  name: string;
  lowest: boolean;
  mean: number;
  bad: number;
  cheapestIn: number;
}

/** Rows of the simulated-figures table (averages, under "More detail" in the summary), in displayed order (lowest average first). */
export async function simRows(page: Page): Promise<SimRow[]> {
  await expand(page, 'More detail: average year');
  const rows = page.getByTestId('sim-table').locator('tbody tr');
  const n = await rows.count();
  const out: SimRow[] = [];
  for (let i = 0; i < n; i++) {
    const head = await rows.nth(i).locator('th').innerText();
    const cells = await rows.nth(i).locator('td:visible').allInnerTexts();
    out.push({
      name: head.replace('Lowest', '').trim(),
      lowest: /Lowest/.test(head),
      mean: money(cells[0]),
      bad: money(cells[cells.length - 2]),
      cheapestIn: Number(/([\d.]+)%/.exec(cells[cells.length - 1])![1]),
    });
  }
  return out;
}

export interface SummaryRow {
  name: string;
  lowest: boolean;
  total: number;
  premiums: number;
  medical: number;
}

/**
 * Rows of the "Care you told us to expect" (deterministic, planned care only) table, in displayed
 * order (lowest total first). That table belongs to the detailed estimate, so this switches the
 * page to it first when needed (the tests that use it cover the detailed model), then opens the
 * breakdown if it is collapsed.
 */
export async function summaryRows(page: Page): Promise<SummaryRow[]> {
  if ((await page.getByTestId('mode-notice').count()) === 0) await useDetailed(page);
  await expand(page, 'Care you told us to expect');
  const rows = page.getByTestId('planned-table').locator('tbody tr');
  const n = await rows.count();
  const out: SummaryRow[] = [];
  for (let i = 0; i < n; i++) {
    const cells = await rows.nth(i).locator('td').allInnerTexts();
    out.push({
      name: cells[0].trim(),
      lowest: i === 0,
      total: money(cells[1]),
      premiums: money(cells[2]),
      medical: money(cells[3]),
    });
  }
  return out;
}

export async function totals(page: Page): Promise<Record<string, number>> {
  return Object.fromEntries((await summaryRows(page)).map((r) => [r.name, r.total]));
}

export async function medicalCosts(page: Page): Promise<Record<string, number>> {
  return Object.fromEntries((await summaryRows(page)).map((r) => [r.name, r.medical]));
}

/** Pill buttons for the covered people ("Adult 1", "Child 2", ...). */
export const personPills = (page: Page): Locator => page.getByRole('button', { name: /^(Adult|Child|Infant|Person) \d+$/ });

export const tierButton = (page: Page, label: string) => page.getByRole('button', { name: label, exact: true });

/** Fill a number field and wait for the app to settle on it. */
export async function fillNumber(loc: Locator, value: number | string) {
  await loc.fill(String(value));
}

/** The plan editor dialog. */
export const editor = (page: Page) => page.getByRole('dialog');

/** Wait for the debounced autosave to land in localStorage. */
export async function savedWorkspace(page: Page, predicate: (ws: Json) => boolean): Promise<Json> {
  let found: Json = null;
  await expect
    .poll(async () => {
      const text = await page.evaluate((k) => window.localStorage.getItem(k), STORAGE_KEY);
      if (!text) return false;
      found = JSON.parse(text);
      return predicate(found);
    })
    .toBe(true);
  return found;
}

/** Seed localStorage before the app starts, only if nothing is stored yet (survives reloads). */
export async function seedStorage(page: Page, workspace: Json) {
  await page.addInitScript(
    ([key, value]) => {
      if (!window.localStorage.getItem(key)) window.localStorage.setItem(key, value);
    },
    [STORAGE_KEY, JSON.stringify(workspace)] as const
  );
}

export async function routePreset(page: Page, workspace: Json, pattern = '**/local/workspace.json') {
  await page.route(pattern, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(workspace) })
  );
}

/** Pick the "Person" pill by name. */
export const pill = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

/** Visible alerts. Next.js adds an empty, visually hidden route announcer with role=alert; ignore it. */
export const alerts = (page: Page) => page.getByRole('alert').filter({ hasText: /\S/ });

/** Opens the header's "Save, open or reset" menu if it is closed (Save to file, Open saved file, Load sample, Reset). */
export async function openSavedData(page: Page): Promise<void> {
  const toggle = page.getByRole('button', { name: 'Save, open or reset' });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
}

/**
 * The first plan you add to the bundled sample replaces the sample plans. Tests that compare a
 * new plan against the sample plans click "Undo" on that notice, which puts the sample plans back
 * in front of the new one.
 */
export async function keepSamplePlans(page: Page) {
  const note = page.getByTestId('sample-removed');
  await expect(note).toBeVisible();
  await note.getByRole('button', { name: 'Undo' }).click();
  await expect(note).toHaveCount(0);
}
