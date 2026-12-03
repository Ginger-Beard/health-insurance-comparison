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

// These tests also cover the detailed estimate, which is hidden unless enabled.
test.use({ detailed: true });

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
  await card.getByRole('button', { name: /^Line by line: two example households/ }).click();
  await expect(card.getByTestId('plan-year-typical')).toContainText('An example household’s year (middle of the range)');
  await expect(card.getByTestId('plan-year-heavy')).toContainText('An example household’s year (a heavy year)');
  await expect(card.getByTestId('plan-breakdown-heavy')).toContainText('Annual premiums');
  // About this estimate explains the method.
  await page.getByRole('button', { name: /^About this estimate/ }).click();
  const about = page.getByTestId('about-population');
  await expect(about).toContainText('replays real people’s years');
  await expect(about).toContainText('years are linked as in the survey');
  await expect(about).toContainText('bins of at least 11');
  await expect(about).toContainText('Survey amounts are scaled to 2027 by CMS projected growth in private-insurance spending per person, by type of service (about +20% from 2024 to 2027).');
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

test('the HSA choice changes the figures and says when the employer money is lost', async ({ page }) => {
  await gotoApp(page);
  const hsa = page.getByTestId('hsa-choice');
  // The sample: the employer asks for $20 a paycheck (26 paychecks) and the choice is "just enough".
  await expect(hsa.getByRole('radio', { name: 'Just enough to get the employer’s money ($20 a paycheck)' })).toBeChecked();
  await expect(page.getByTestId('hsa-summary')).toContainText('Counted: $520 a year ($20 a paycheck)');
  await expect(page.getByTestId('hsa-forfeit')).toHaveCount(0);
  const before = await means(page);

  // Nothing: the $1,200 employer money is lost and less tax is saved, so the HSA plan costs more.
  await hsa.getByRole('radio', { name: 'Nothing', exact: true }).check();
  await expect(page.getByTestId('hsa-forfeit')).toHaveText('You\'d miss the employer’s $1,200 because you\'d put in less than $20 a paycheck.');
  await expect.poll(async () => (await means(page))['Sample HSA Saver']).toBeGreaterThan(before['Sample HSA Saver'] + 1000);
  expect((await means(page))['Sample Choice PPO']).toBe(before['Sample Choice PPO']);
  await expect(page.getByTestId('verdict-changes')).toContainText('Assumes you put nothing into the HSA yourself.');

  // The most allowed: more tax saved, so the HSA plan costs less than with the minimum.
  await hsa.getByRole('radio', { name: /^The most allowed \(\$[\d,]+ a year\)$/ }).check();
  await expect(page.getByTestId('hsa-forfeit')).toHaveCount(0);
  await expect.poll(async () => (await means(page))['Sample HSA Saver']).toBeLessThan(before['Sample HSA Saver']);

  // Another amount: the field appears; $100 a year is below the minimum.
  await hsa.getByRole('radio', { name: 'Another amount' }).check();
  const own = page.getByLabel('Your HSA contribution per year');
  await own.fill('100');
  await expect(page.getByTestId('hsa-forfeit')).toBeVisible();
  await savedWorkspace(page, (ws) => ws.tax.hsaChoice === 'custom' && ws.tax.hsaContribution === 100);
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
  // Hand-derived: typical national 2024 survey prices pcp 158, specialist 219, generic 10, scaled to the 2027 plan year
  // by the CMS price index (physician/clinical 112.9 / 108.0 = 1.04537: pcp round(165.17) = 165, specialist
  // round(228.94) = 229; drugs 106.1 / 99.1 = 1.07064: generic round(10.71) = 11); urgent care is the unsourced
  // default 200 (never scaled). Care = 6 PCP, 2 specialist, 1 urgent care, 24 generic fills (12 own + 12 from the
  // care pattern); 26 paychecks; tax saving 19.65% ($100,000 joint, no state, all inside one bracket) on premiums
  // (and the $7,000 HSA). Only the HSA plan pays full prices; the copay plans are unchanged by the prices.
  //   Copay EPO:  8,970 + (6x30 + 2x55 + 65 + 24x5 = 475) - 0.1965 x 8,970 = 7,682.40
  //   Choice PPO: 15,340 + (6x20 + 2x45 + 50 + 24x8 = 452) - 0.1965 x 15,340 = 12,777.69
  //   Value PPO:  11,700 + (6x15 + 2x35 + 40 + 24x7 = 368) - 0.1965 x 11,700 = 9,768.95
  //   HSA Saver:  5,330 + (all under the deductible: 990 + 458 + 200 + 264 = 1,912) - 1,200 - 0.1965 x 12,330 = 3,619.16
  expect(rows).toEqual({ 'Sample Copay EPO': 7682, 'Sample Choice PPO': 12778, 'Sample Value PPO': 9769, 'Sample HSA Saver': 3619 });
  await expect(page.getByTestId('verdict-changes')).toContainText(/bills run high|with typical bills/);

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
