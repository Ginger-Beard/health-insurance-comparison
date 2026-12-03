// The population estimate (the default) and the switch to and from the detailed estimate.
// Uses only the bundled fictional sample and a fictional old-format fixture; every request that
// leaves the app's own origin fails the test (helpers.ts).

import * as path from 'node:path';
import {
  expect,
  gotoApp,
  openAdvanced,
  openCare,
  openExpectedCare,
  pill,
  planCard,
  savedWorkspace,
  simRows,
  summaryRows,
  test,
  openSavedData,
} from './helpers';

const means = async (page: import('@playwright/test').Page) => Object.fromEntries((await simRows(page)).map((r) => [r.name, r.mean]));

test('first load is the population estimate: four steps and no care questions visible', async ({ page }) => {
  await gotoApp(page);
  await expect(page.getByRole('heading', { level: 2, name: /^Step \d:/ })).toHaveText(['Step 1: Your plans', 'Step 2: Who’s covered', 'Step 3: What you pay per paycheck', 'Step 4: Taxes and HSA']);
  // No care patterns, exact counts, odds or price inputs on screen.
  for (const name of [/Regular specialist follow-ups/, /Weekly therapy/]) await expect(page.getByRole('checkbox', { name })).toHaveCount(0);
  await expect(page.getByLabel(/Primary Care Visits/i)).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^What might happen/ })).toHaveCount(0);
  await expect(page.getByTestId('anchor-question')).toHaveCount(0);
  // The expected-care question is there but collapsed; the Advanced section too.
  await expect(page.getByRole('button', { name: /^Does anyone expect more or less care/ })).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByRole('button', { name: /^Advanced: describe your care in detail/ })).toHaveAttribute('aria-expanded', 'false');
  // No price-level switch and no notice about the detailed estimate.
  await expect(page.getByRole('button', { name: 'High bills' })).toHaveCount(0);
  await expect(page.getByTestId('mode-notice')).toHaveCount(0);
});

test('the verdict and the main chart render, with the band where most households fall', async ({ page }) => {
  await gotoApp(page);
  await expect(page.getByTestId('verdict-headline')).toContainText('households like yours');
  const chart = page.getByTestId('population-chart');
  await expect(chart.locator('svg polyline')).toHaveCount(4);
  await expect(chart.getByTestId('most-households-band')).toBeVisible();
  await expect(page.getByTestId('curve-takeaway')).not.toContainText(/NaN|undefined/);
  // Win shares and ranges sit in the collapsed detail.
  await page.getByRole('button', { name: /^More detail: how often each plan wins/ }).click();
  await expect(page.getByRole('heading', { name: 'How often each plan is the cheapest' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Range of likely totals' })).toBeVisible();
  // A plan card shows a typical and a heavy household year line by line.
  const card = planCard(page, 'Sample HSA Saver');
  await card.getByRole('button', { name: /^What a typical year and a heavy year/ }).click();
  await expect(card.getByTestId('plan-year-typical')).toContainText('A typical year');
  await expect(card.getByTestId('plan-year-heavy')).toContainText('A heavy year');
  await expect(card.getByTestId('plan-breakdown-heavy')).toContainText('Annual premiums');
  // About this estimate explains the method.
  await page.getByRole('button', { name: /^About this estimate/ }).click();
  const about = page.getByTestId('about-population');
  await expect(about).toContainText('replays real people’s years');
  await expect(about).toContainText('drawn independently');
  await expect(about).toContainText('bins of at least 11');
  await expect(about).toContainText('2024 dollars');
  await expect(page.getByTestId('about-citation')).toContainText('Estimates computed by this project from MEPS public-use data.');
});

test('changing a person’s expected care changes the result', async ({ page }) => {
  await gotoApp(page);
  const before = await means(page);
  await openExpectedCare(page);
  await page.getByTestId('expected-care-adult-1').getByRole('radio', { name: 'Much more' }).click();
  await expect(page.getByRole('button', { name: /^Does anyone expect more or less care/ })).toContainText('Adult 1: much more');
  await expect.poll(async () => (await means(page))['Sample Choice PPO']).toBeGreaterThan(before['Sample Choice PPO']);
  await savedWorkspace(page, (ws) => ws.household.people[0].riskLevel === 'veryHeavy');
  await page.getByTestId('expected-care-adult-1').getByRole('radio', { name: 'Less than most' }).click();
  await expect.poll(async () => (await means(page))['Sample Choice PPO']).toBeLessThan(before['Sample Choice PPO']);
});

test('the HSA contribution changes totals and warns below the employer minimum', async ({ page }) => {
  await gotoApp(page);
  const own = page.getByLabel('Your HSA contribution per year');
  const max = Number((await own.inputValue()) || '0');
  expect(max).toBeGreaterThan(0);
  await expect(page.locator('#step-taxes')).toContainText('per paycheck');
  const before = await means(page);
  await own.fill('100');
  // The sample employer asks for $20 a paycheck.
  await expect(page.getByText(/Below the \$20\/paycheck minimum/)).toBeVisible();
  // Less tax saved on HSA money: the HSA plan costs more; the others are unchanged.
  await expect.poll(async () => (await means(page))['Sample HSA Saver']).toBeGreaterThan(before['Sample HSA Saver']);
  expect((await means(page))['Sample Choice PPO']).toBe(before['Sample Choice PPO']);
});

test('an old detailed workspace loads in the detailed estimate with the same totals, and can be switched', async ({ page }) => {
  await gotoApp(page);
  const chooser = page.waitForEvent('filechooser');
  await openSavedData(page);
  await page.getByRole('button', { name: 'Open saved file', exact: true }).click();
  await (await chooser).setFiles(path.join(__dirname, '../fixtures/old-detailed-workspace.json'));
  await expect(page.getByRole('status').filter({ hasText: 'Imported' })).toBeVisible();
  await expect(page.getByTestId('mode-notice')).toContainText('Switch to the simpler estimate');
  // The old file has no ages: typical ones are filled in and the coverage step asks once for real ones.
  await expect(page.getByTestId('ages-assumed')).toContainText('Add ages for a closer estimate');
  // Planned-care totals computed with the detailed engine before the population estimate existed
  // (typical prices, which the survey-verification fixes did not change).
  const rows = Object.fromEntries((await summaryRows(page)).map((r) => [r.name, r.total]));
  // Hand-derived: typical national survey prices pcp 158, specialist 219, urgent care 200, generic 10; care =
  // 6 PCP, 2 specialist, 1 urgent care, 24 generic fills (12 own + 12 from the care pattern); 26 paychecks;
  // tax saving 19.65% ($100,000 joint, no state, all inside one bracket) on premiums (and the $7,000 HSA).
  //   Copay EPO:  8,970 + (6x30 + 2x55 + 65 + 24x5 = 475) - 0.1965 x 8,970 = 7,682.40
  //   Choice PPO: 15,340 + (6x20 + 2x45 + 50 + 24x8 = 452) - 0.1965 x 15,340 = 12,777.69
  //   Value PPO:  11,700 + (6x15 + 2x35 + 40 + 24x7 = 368) - 0.1965 x 11,700 = 9,768.95
  //   HSA Saver:  5,330 + (all under the deductible: 948 + 438 + 200 + 240 = 1,826) - 1,200 - 0.1965 x 12,330 = 3,533.16
  expect(rows).toEqual({ 'Sample Copay EPO': 7682, 'Sample Choice PPO': 12778, 'Sample Value PPO': 9769, 'Sample HSA Saver': 3533 });
  await expect(page.getByTestId('verdict-robustness')).toBeVisible();

  await page.getByRole('button', { name: 'Switch to the simpler estimate' }).click();
  await expect(page.getByTestId('mode-notice')).toHaveCount(0);
  await expect(page.getByTestId('verdict-headline')).toContainText('households like yours');
  const saved = await savedWorkspace(page, (ws) => ws.estimateMode === 'population');
  // The detailed inputs are kept for switching back.
  expect(saved.household.people[0].blocks).toEqual([{ blockId: 'monthly-generic' }]);
  await openAdvanced(page);
  await expect(page.getByRole('button', { name: /^Advanced: describe your care in detail/ })).toContainText('Holds');
});

test('the Advanced section holds the detailed controls, and they still work', async ({ page }) => {
  await gotoApp(page);
  await openAdvanced(page);
  await expect(page.getByTestId('estimate-mode')).toBeVisible();
  // In the population estimate the detailed inputs do not move the results.
  const before = await means(page);
  await openCare(page);
  await pill(page, 'Adult 1').click();
  await page.getByRole('checkbox', { name: 'Weekly therapy' }).check();
  await expect(page.getByText('Nothing below changes the results until you choose “My care in detail”.')).toBeVisible();
  expect(await means(page)).toEqual(before);
  // Switched on, the care pattern is priced: 48 therapy visits at the EPO's $30 copay.
  await page.getByTestId('estimate-mode').getByRole('radio', { name: 'My care in detail' }).click();
  const withTherapy = Object.fromEntries((await summaryRows(page)).map((r) => [r.name, r]));
  await page.getByRole('checkbox', { name: 'Weekly therapy' }).uncheck();
  await expect.poll(async () => Object.fromEntries((await summaryRows(page)).map((r) => [r.name, r.medical]))['Sample Copay EPO']).toBe(withTherapy['Sample Copay EPO'].medical - 48 * 30);
});

test('no horizontal scroll on a phone with the population results', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await gotoApp(page);
  await openExpectedCare(page);
  await page.getByRole('button', { name: /^More detail: how often each plan wins/ }).click();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});
