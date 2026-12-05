// Network-price lookup, end to end, against a MOCKED price service only. Every response comes
// from tests/fixtures/ratecommons-mock.ts (invented numbers) through Playwright route
// interception; the guard in helpers.ts aborts anything that would reach the real host.

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Page } from '@playwright/test';
import { editor, expect, gotoApp, openAbout, openNetworkPrices, openPrices, planCard, RATECOMMONS_HOST, sampleWorkspace, savedWorkspace, seedStorage, test, totals, openSavedData } from './helpers';
import { mockRateCommons } from '../fixtures/ratecommons-mock';
import { parseSbcPlainText } from '../../lib/sbc/layout';
import { renderSbcPdf } from '../sbc/pdf-fixture';

// These tests also cover the detailed estimate, which is hidden unless enabled.
test.use({ detailed: true });

test.use({ allowedHosts: [RATECOMMONS_HOST] });

const DISCLOSURE = /This looks up prices from RateCommons \(ratecommons\.org\), a free public service not run by this project\. It sends your plan’s insurer, the network you pick, your state and a list of billing codes\. Your household, your premiums and everything else stay in this browser\./;
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': 'content-type, accept' };

interface Seen {
  path: string;
  body: unknown;
}

/** Serve the mock for the service host; returns the list of (non-preflight) requests it answered. */
async function serveMock(page: Page, opts: { unreachable?: boolean } = {}): Promise<Seen[]> {
  const seen: Seen[] = [];
  await page.route(/^https:\/\/www\.ratecommons\.org\//, async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
    const url = new URL(req.url());
    const text = req.postData();
    const body = text ? JSON.parse(text) : undefined;
    seen.push({ path: url.pathname, body });
    if (opts.unreachable) return route.abort('namenotresolved');
    return route.fulfill({ status: 200, headers: { ...CORS, 'content-type': 'application/json' }, body: JSON.stringify(mockRateCommons(url.pathname, body)) });
  });
  return seen;
}

const HDHP = 'Sample HSA Saver';
const PPO = 'Sample Value PPO';

/** The sample workspace with two plans on the same (fictional) Anthem network, care in Ohio. */
function seededWorkspace() {
  const ws = sampleWorkspace();
  for (const p of ws.planSet.plans) {
    if (p.name === HDHP || p.name === PPO) {
      p.insurer = 'Anthem';
      p.network = 'National Access';
    }
  }
  ws.tax.state = 'OH';
  return ws;
}
const planId = (name: string) => seededWorkspace().planSet.plans.find((p: { name: string }) => p.name === name).id as string;
const planBox = (page: Page, name: string) => page.getByTestId(`np-plan-${planId(name)}`);
const lookupButton = (page: Page, name: string) => planBox(page, name).getByRole('button', { name: /^Look up negotiated prices from RateCommons/ });

async function lookUp(page: Page, name: string) {
  await lookupButton(page, name).click();
  const box = planBox(page, name);
  await expect(box.getByRole('group', { name: 'Which of these is your network?' })).toBeVisible();
  await box.getByRole('button', { name: 'Get prices for this network' }).click();
  await expect(box.getByTestId('np-table')).toBeVisible();
  return box;
}

test('nothing is sent on page load, and the disclosure is visible beside every lookup button', async ({ page }) => {
  const seen = await serveMock(page);
  await seedStorage(page, seededWorkspace());
  await gotoApp(page);
  await openNetworkPrices(page);
  await expect(page.getByRole('heading', { name: 'Network prices' })).toBeVisible();
  for (const name of [HDHP, PPO]) {
    const container = planBox(page, name).getByTestId('np-lookup');
    await expect(container.getByRole('button', { name: /^Look up negotiated prices from RateCommons/ })).toBeVisible();
    await expect(container.getByTestId('np-disclosure')).toBeVisible();
    await expect(container.getByTestId('np-disclosure')).toHaveText(DISCLOSURE);
    await expect(container.getByRole('link', { name: 'About RateCommons' })).toHaveAttribute('href', 'https://www.ratecommons.org');
  }
  // Interact with everything nearby: still nothing sent.
  await page.getByRole('radio', { name: 'At an independent lab or imaging centre' }).check();
  await page.getByRole('button', { name: /^Network prices: none/ }).first().click();
  await page.reload();
  await openNetworkPrices(page);
  await expect(page.getByRole('heading', { name: 'Network prices' })).toBeVisible();
  await page.waitForTimeout(300);
  expect(seen).toEqual([]);
  // The privacy note says exactly what can leave the browser.
  await expect(page.getByText(/Nothing you enter is sent\s+anywhere, with one exception that only happens when you start it/)).toBeVisible();
});

test('a lookup shows the picker, applies the prices, changes the totals and shows where each came from', async ({ page }) => {
  const seen = await serveMock(page);
  await seedStorage(page, seededWorkspace());
  await gotoApp(page);
  await openNetworkPrices(page);
  const before = await totals(page);

  await lookupButton(page, HDHP).click();
  const box = planBox(page, HDHP);
  const picker = box.getByRole('group', { name: 'Which of these is your network?' });
  await expect(picker).toBeVisible();
  // Best match for "National Access" is preselected, with its provider-group count.
  await expect(picker.getByRole('radio', { name: /Anthem National Access \(120 provider groups\)/ })).toBeChecked();
  expect(seen.map((s) => s.path)).toEqual(['/api/status', '/api/tool/market_distribution']);
  expect((seen[1].body as Record<string, unknown>).network).toBeUndefined();
  expect(seen[1].body).toMatchObject({ code: '99213', state: 'OH', payer: 'anthem', group_by: 'product', specialty: 'Family Medicine' });

  await box.getByRole('button', { name: 'Get prices for this network' }).click();
  await expect(box.getByTestId('np-table')).toBeVisible();
  // Every request carries only insurer, network, state and codes: nothing about the household or premiums.
  for (const s of seen) {
    const keys = Object.keys((s.body as Record<string, unknown>) ?? {});
    expect(keys.every((k) => ['code', 'state', 'payer', 'network', 'specialty', 'group_by', 'place'].includes(k))).toBe(true);
  }
  // Mean of 99213 (110) and 99214 (160) family-medicine medians.
  await expect(box.getByTestId('np-value-pcp')).toContainText('$135');
  await expect(box.getByTestId('np-value-pcp')).toContainText('applied');
  // The chiropractor code has only 3 provider groups: flagged, not applied.
  await expect(box.getByTestId('np-value-chiroAcupuncture')).toContainText('not applied');
  await expect(box.getByTestId('np-flag-chiroAcupuncture')).toContainText('only 3 provider groups');
  await expect(box.getByRole('checkbox', { name: /Use the network price for Chiropractic/ })).toBeDisabled();
  // ER figures are reference only.
  await expect(box.getByTestId('np-reference')).toContainText('hospital facility fee: $1,400');
  await expect(box.getByTestId('np-reference')).toContainText('emergency doctor’s fee: $210');
  await expect(box.getByTestId('np-row-emergencyRoom')).toHaveCount(0);
  // How it was worked out.
  await box.getByTestId('np-row-pcp').locator('xpath=following-sibling::tr[1]').getByText('How this was worked out').click();
  await expect(box.getByText(/Code 99214 \(Office visit, existing patient, more involved \(level 4\)\), clinicians: Family Medicine: median \$160/)).toBeVisible();

  // Nothing changes until "Use these prices".
  expect(await totals(page)).toEqual(before);
  await box.getByRole('button', { name: 'Use these prices' }).click();
  await expect(box.getByTestId('np-status')).toContainText('Using network prices for 8 services from Anthem National Access (Ohio, tests and scans at a hospital)');
  const after = await totals(page);
  expect(after[HDHP]).not.toBe(before[HDHP]);
  for (const name of Object.keys(before)) if (name !== HDHP) expect(after[name]).toBe(before[name]);

  // Plan card: collapsed network row and per-line provenance.
  const card = planCard(page, HDHP);
  await card.getByRole('button', { name: /^Network prices: 8 used from Anthem National Access/ }).click();
  await expect(card.getByText(/Primary care visit: network price \$135 \(assumed \$[\d,]+\)/)).toBeVisible();
  await card.getByRole('button', { name: /^Care you told us to expect/ }).click();
  await card.getByRole('button', { name: /Office visits & therapy/ }).click();
  await expect(card.getByTestId('price-source').filter({ hasText: 'network price $135' }).first()).toBeVisible();

  // Assumed prices panel marks the override; the ER assumption is untouched.
  await openPrices(page);
  await expect(page.getByTestId('price-override-pcp')).toContainText(`Network price on ${HDHP} ($135)`);
  await expect(page.getByTestId('price-override-emergencyRoom')).toHaveCount(0);
  await expect(page.getByTestId('price-override-chiroAcupuncture')).toHaveCount(0);
  const ws = await savedWorkspace(page, (w) => !!w.planSet.plans.find((p: { name: string }) => p.name === HDHP).networkPrices);
  const saved = ws.planSet.plans.find((p: { name: string }) => p.name === HDHP).networkPrices;
  // The workspace's own price inputs are untouched by a lookup (no override appears).
  expect(ws.priceBasis).toEqual(sampleWorkspace().priceBasis);
  expect(saved.values.emergencyRoom).toBeUndefined();
  expect(saved.values.chiroAcupuncture).toBeUndefined();
  expect(saved.source).toMatchObject({ provider: 'ratecommons', payer: 'anthem', product: 'Anthem National Access', state: 'OH', setting: 'hospital', dataBuilt: '2026-10-01T00:00:00Z' });

  // About this estimate names the plan, source and caveats.
  await openAbout(page);
  const about = page.getByTestId('about-network');
  await expect(about).toContainText(`${HDHP} uses network prices looked up by your browser from RateCommons (ratecommons.org)`);
  await expect(about).toContainText("not your own doctors' prices");

  // Per-row off switch puts the assumption back; "Clear network prices" removes everything.
  await box.getByRole('checkbox', { name: /Use the network price for Primary care visit/ }).uncheck();
  await expect(box.getByTestId('np-status')).toContainText('Using network prices for 7 services');
  await box.getByRole('button', { name: 'Clear network prices' }).click();
  await expect(box.getByTestId('np-status')).toHaveText('Using the assumed prices.');
  expect(await totals(page)).toEqual(before);
});

test('the hospital / independent answer changes the test and scan prices', async ({ page }) => {
  await serveMock(page);
  await seedStorage(page, seededWorkspace());
  await gotoApp(page);
  await openNetworkPrices(page);
  const box = await lookUp(page, HDHP);
  // Hospital (default): labs mean(30, 45, 160) = 78; imaging mean(1300, 1250, 1500) = 1,350.
  await expect(box.getByTestId('np-value-labXray')).toContainText('$78');
  await expect(box.getByTestId('np-value-imaging')).toContainText('$1,350');
  await expect(box.getByTestId('np-setting-imaging')).toHaveText('Hospital $1,350 · Independent $467');
  // Independent: labs mean(12, 18, 45) = 25; imaging mean(450, 430, 520) = 467. Office visits unchanged.
  await page.getByRole('radio', { name: 'At an independent lab or imaging centre' }).check();
  await expect(box.getByTestId('np-value-labXray')).toContainText('$25');
  await expect(box.getByTestId('np-value-imaging')).toContainText('$467');
  await expect(box.getByTestId('np-value-pcp')).toContainText('$135');
  await box.getByRole('button', { name: 'Use these prices' }).click();
  await expect(box.getByTestId('np-status')).toContainText('tests and scans at an independent lab or imaging centre');
});

test.describe('service unreachable', () => {
  test.use({ allowIssues: true });
  test('shows the friendly error and changes nothing', async ({ page, issues }) => {
    const seen = await serveMock(page, { unreachable: true });
    await seedStorage(page, seededWorkspace());
    await gotoApp(page);
    await openNetworkPrices(page);
    const before = await totals(page);
    await lookupButton(page, HDHP).click();
    const err = planBox(page, HDHP).getByTestId('np-error');
    await expect(err).toBeVisible();
    await expect(err).toContainText('Could not reach RateCommons (ratecommons.org)');
    await expect(err).toContainText('DNS filters');
    await expect(err).toContainText('Nothing was changed');
    // One try plus one retry, no more.
    expect(seen.map((s) => s.path)).toEqual(['/api/status', '/api/status']);
    expect(await totals(page)).toEqual(before);
    await expect(planBox(page, HDHP).getByTestId('np-status')).toHaveText('Using the assumed prices.');
    // Only the expected failures (the mocked host), nothing else.
    expect(issues.filter((i) => !i.includes('ratecommons.org') && !/Failed to load resource/.test(i))).toEqual([]);
  });
});

test('a second plan on the same network reuses the saved answers (no new requests)', async ({ page }) => {
  const seen = await serveMock(page);
  await seedStorage(page, seededWorkspace());
  await gotoApp(page);
  await openNetworkPrices(page);
  const first = await lookUp(page, HDHP);
  await first.getByRole('button', { name: 'Use these prices' }).click();
  const count = seen.length;
  // status + resolve + 25 network queries (17 clinician, 8 hospital).
  expect(count).toBe(27);
  const second = await lookUp(page, PPO);
  await expect(second.getByTestId('np-value-pcp')).toContainText('$135');
  expect(seen.length).toBe(count);
  await second.getByRole('button', { name: 'Use these prices' }).click();
  await expect(second.getByTestId('np-status')).toContainText('from Anthem National Access');
  // After a reload the answers come from localStorage: still nothing new.
  await page.reload();
  await openNetworkPrices(page);
  await lookUp(page, HDHP);
  expect(seen.length).toBe(count);
});

test('export and import keep network prices', async ({ page, browser }, testInfo) => {
  await serveMock(page);
  await seedStorage(page, seededWorkspace());
  await gotoApp(page);
  await openNetworkPrices(page);
  const box = await lookUp(page, HDHP);
  await box.getByRole('button', { name: 'Use these prices' }).click();
  const withPrices = await totals(page);
  const download = page.waitForEvent('download');
  await openSavedData(page);
  await page.getByRole('button', { name: 'Save to file' }).click();
  const file = testInfo.outputPath('export.json');
  await (await download).saveAs(file);
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const plan = data.planSet.plans.find((p: { name: string }) => p.name === HDHP);
  expect(plan.insurer).toBe('Anthem');
  expect(plan.networkPrices.values.pcp).toBe(135);

  const ctx = await browser.newContext();
  const fresh = await ctx.newPage();
  await gotoApp(fresh);
  await openNetworkPrices(fresh);
  await fresh.locator('input[type=file][accept*="json"]').setInputFiles(file);
  await expect(fresh.getByText(`Imported ${path.basename(file)}.`)).toBeVisible();
  await expect(fresh.getByTestId(`np-plan-${planId(HDHP)}`).getByTestId('np-status')).toContainText('Using network prices for 5 services from Anthem National Access');
  // Opened in the population estimate: lab/X-ray, urgent care and echo have no survey amount to rescale.
  await expect(fresh.getByTestId(`np-plan-${planId(HDHP)}`).getByTestId('np-status')).toContainText('3 more were looked up; not used by this estimate.');
  expect(await totals(fresh)).toEqual(withPrices);
  await ctx.close();
});

test('after an SBC import the plan list offers the lookup, and nothing is sent until it is clicked', async ({ page }) => {
  const seen = await serveMock(page);
  await gotoApp(page);
  await openNetworkPrices(page);
  // A synthetic SBC (invented plan) whose header names a national carrier, used only as an identifier.
  const text = fs
    .readFileSync(path.join(__dirname, '../sbc/fixtures/northwind-gold-ppo.txt'), 'utf8')
    .replace('Northwind Health Alliance: Evergreen Gold PPO', 'Anthem Insurance Companies: National Access Gold');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sbc-np-'));
  try {
    const pdf = Buffer.from(renderSbcPdf(parseSbcPlainText(text)).bytes);
    await page.getByTestId('sbc-file-input').setInputFiles({ name: 'synthetic.pdf', mimeType: 'application/pdf', buffer: pdf });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const dlg = editor(page);
  await expect(dlg).toBeVisible({ timeout: 20_000 });
  await expect(dlg.getByTestId('sbc-insurer')).toContainText('Insurer: Anthem');
  // "National Access Gold" reads like a network name, so a name is proposed from type and deductible.
  await expect(dlg.getByLabel('Plan name')).toHaveValue('PPO 1500');
  await dlg.getByRole('button', { name: 'Show every field' }).click();
  await expect(dlg.getByLabel('Insurer (optional)')).toHaveValue('Anthem');
  await dlg.getByRole('button', { name: 'Add plan' }).click();
  await expect(dlg).toHaveCount(0);

  const offer = page.getByTestId('np-import-offer');
  await expect(offer).toBeVisible();
  await expect(offer.getByTestId('np-disclosure')).toHaveText(DISCLOSURE);
  await page.waitForTimeout(300);
  expect(seen).toEqual([]);

  // Choose the state, then start the lookup from the offer.
  await page.getByLabel('State where you get care').selectOption('OH');
  expect(seen).toEqual([]);
  await offer.getByRole('button', { name: /^Look up negotiated prices from RateCommons/ }).click();
  await expect(page.getByRole('group', { name: 'Which of these is your network?' })).toBeVisible();
  expect(seen.map((s) => s.path)).toEqual(['/api/status', '/api/tool/market_distribution']);
});
