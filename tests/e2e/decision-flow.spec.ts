// The decision flow: no ranking until every premium is in ($0 counts), the HSA question as choices
// with the employer's minimum, the one-line HSA notes, the first own plan replacing the sample,
// the detailed estimate hidden by default and the answer on a phone's first screen.
// Uses only the bundled fictional sample and synthetic SBC fixtures.

import * as fs from 'node:fs';
import * as path from 'node:path';
import { banner, editor, expect, figureRows, gotoApp, openSavedData, sampleWorkspace, savedWorkspace, seedStorage, test } from './helpers';
import { parseSbcPlainText } from '../../lib/sbc/layout';
import { renderSbcPdf } from '../sbc/pdf-fixture';

const premium = (page: import('@playwright/test').Page, plan: string) => page.getByLabel(`${plan} premium per paycheck`);

test('no comparison while a premium is missing; $0 counts as entered', async ({ page }) => {
  await gotoApp(page);
  const field = premium(page, 'Sample Value PPO');
  await field.fill('');
  const headline = page.getByTestId('verdict-headline');
  await expect(headline).toHaveText('Add the premium for Sample Value PPO to see a comparison.');
  // Nothing ranks the plans meanwhile: no figures, no averages, no chart, no plan-card totals.
  await expect(page.getByTestId('figures-table')).toHaveCount(0);
  await expect(page.getByTestId('sim-table')).toHaveCount(0);
  await expect(page.getByTestId('population-chart')).toHaveCount(0);
  await expect(page.getByTestId('odds-missing')).toBeVisible();
  await expect(page.getByTestId('plan-sim')).toHaveCount(0);
  await expect(page.getByTestId('plan-sim-missing')).toHaveCount(4);
  await expect(page.locator('#step-premiums')).toContainText('1 plan has no premium yet for Employee + Family.');
  await expect(field).toHaveAttribute('data-missing', 'true');
  await savedWorkspace(page, (ws) => ws.planSet.plans[2].premiumEntered.family === false);

  // The prompt's button goes to the field.
  await page.getByTestId('go-to-premiums').click();
  await expect(field).toBeFocused();

  // A free plan: 0 is a premium.
  await field.fill('0');
  await expect(page.getByTestId('figures-row')).toHaveCount(4);
  await expect(headline).not.toContainText('Add the premium');
  await expect(field).not.toHaveAttribute('data-missing', 'true');
  await savedWorkspace(page, (ws) => ws.planSet.plans[2].premiumEntered.family === true && ws.planSet.plans[2].premiumPerPaycheck.family === 0);
  await page.reload();
  await expect(banner(page)).toHaveText(/\S/);
  await expect(premium(page, 'Sample Value PPO')).toHaveValue('0');
  await expect(page.getByTestId('figures-row')).toHaveCount(4);
});

test('the pay frequency comes first in step 3 and names twice a month', async ({ page }) => {
  await gotoApp(page);
  const step = page.locator('#step-premiums');
  const freq = step.getByLabel('How often you are paid');
  await expect(freq.locator('option', { hasText: 'Twice a month, semi-monthly (24 a year)' })).toHaveCount(1);
  const freqBox = await freq.boundingBox();
  const firstPremium = await premium(page, 'Sample Copay EPO').boundingBox();
  expect(freqBox!.y).toBeLessThan(firstPremium!.y);
});

test('an imported plan waits for its premium, then the comparison appears', async ({ page }) => {
  const text = fs.readFileSync(path.join(__dirname, '../sbc/fixtures/northwind-gold-ppo.txt'), 'utf8');
  const pdf = Buffer.from(renderSbcPdf(parseSbcPlainText(text)).bytes);
  await gotoApp(page);
  await page.getByTestId('sbc-file-input').setInputFiles({ name: 'synthetic.pdf', mimeType: 'application/pdf', buffer: pdf });
  const dlg = editor(page);
  await expect(dlg).toBeVisible({ timeout: 20_000 });
  const name = await dlg.getByLabel('Plan name').inputValue();
  // Saved without a premium: an SBC never has one.
  await dlg.getByRole('button', { name: 'Add plan' }).click();
  await expect(dlg).toHaveCount(0);
  await expect(page.getByTestId('sample-removed')).toContainText('Sample plans removed');
  await expect(page.getByTestId('verdict-headline')).toHaveText(`Add the premium for ${name} to see a comparison.`);
  await expect(premium(page, name)).toHaveValue('');
  await premium(page, name).fill('180');
  await expect(page.getByTestId('figures-row')).toHaveCount(1);
  await expect(page.getByTestId('verdict-headline')).toContainText('would cost about');
});

test('adding a plan by hand replaces the sample; Load sample plans brings it back', async ({ page }) => {
  await gotoApp(page);
  await page.getByRole('button', { name: 'Add a plan' }).click();
  const dlg = editor(page);
  await dlg.getByLabel('Plan name').fill('Hand Plan');
  await dlg.getByLabel('Deductible: individual').fill('500');
  await dlg.getByLabel('Deductible: family').fill('1000');
  await dlg.getByLabel('Out-of-pocket max: individual').fill('2000');
  await dlg.getByLabel('Out-of-pocket max: family').fill('4000');
  await dlg.getByLabel('Employee + Family: premium per paycheck').fill('150');
  await dlg.getByRole('button', { name: 'Add plan' }).click();
  await expect(page.getByTestId('sample-removed')).toBeVisible();
  await expect(page.getByTestId('plan-card')).toHaveCount(1);
  await expect(page.getByTestId('first-run')).toHaveCount(0);
  const saved = await savedWorkspace(page, (ws) => ws.planSet.plans.length === 1);
  // The sample's employer minimum is a sample figure, so it goes with the sample plans.
  expect(saved.planSet.name).toBe('My plans');
  expect(saved.tax.employerHsaMinPerPaycheck.family).toBe(0);
  // A second plan is added, not swapped.
  await page.getByRole('button', { name: 'Duplicate Hand Plan', exact: true }).click();
  await editor(page).getByRole('button', { name: 'Add plan' }).click();
  await expect(page.getByTestId('plan-card')).toHaveCount(2);

  page.once('dialog', (d) => void d.accept());
  await openSavedData(page);
  await page.getByRole('button', { name: 'Load sample plans' }).click();
  await expect(page.getByTestId('plan-card')).toHaveCount(4);
  await expect(banner(page)).toHaveText('Showing the fictional sample plans.');
});

test('the employer HSA minimum is asked in step 3 and drives the "just enough" choice', async ({ page }) => {
  await gotoApp(page);
  // Asked per plan, in the row of the HSA plan that has employer money; it starts at the shared figure.
  const min = page.getByLabel("Sample HSA Saver: minimum you must put in your HSA per paycheck to get the employer's money");
  await expect(min).toHaveValue('20');
  const hsa = page.getByTestId('hsa-choice');
  await min.fill('25');
  // 25 x 26 paychecks = 650.
  await expect(hsa.getByRole('radio', { name: 'Just enough to get the employer’s money ($25 a paycheck)' })).toBeChecked();
  await expect(page.getByTestId('hsa-summary')).toContainText('Counted: $650 a year ($25 a paycheck)');
  // No minimum: the choice is not offered, and nothing is put in.
  await min.fill('');
  await expect(hsa.getByRole('radio', { name: /^Just enough/ })).toHaveCount(0);
  await expect(hsa.getByRole('radio', { name: 'Nothing', exact: true })).toBeChecked();
  await expect(page.getByTestId('hsa-forfeit')).toHaveCount(0);
});

test('the HSA notes appear only when they apply, and the catch-up shows from 55', async ({ page }) => {
  await gotoApp(page);
  await expect(page.getByTestId('note-fsa-grace')).toContainText("you can't contribute to an HSA until the grace period ends");
  await expect(page.getByTestId('note-medicare')).toHaveCount(0);
  await expect(page.getByTestId('note-adult-child')).toHaveCount(0);
  await expect(page.getByTestId('hsa-summary')).not.toContainText('catch-up');
  const maxLabel = async () => Number((await page.getByTestId('hsa-choice').locator('label').filter({ hasText: 'The most allowed' }).innerText()).match(/\$([\d,]+) a year/)![1].replace(/,/g, ''));
  const before = await maxLabel();

  await page.getByLabel('Age of Adult 1').fill('56');
  await expect(page.getByTestId('hsa-summary')).toContainText('catch-up for age 55 and over');
  await expect.poll(maxLabel).toBeGreaterThan(before);
  // At 65 and over the passive note is replaced by one question (default No).
  await page.getByLabel('Age of Adult 1').fill('66');
  const medicare = page.getByTestId('medicare-question');
  await expect(medicare).toContainText('Will you be on Medicare (including Part A) during 2027?');
  await expect(medicare.getByRole('radio', { name: 'No', exact: true })).toBeChecked();
  await expect(page.getByTestId('note-medicare')).toHaveCount(0);
  await page.getByLabel('Age of Child 1').fill('20');
  await expect(page.getByTestId('note-adult-child')).toHaveText("An adult child's bills can be paid from your HSA only if they are your tax dependent.");
});

test('the plan cards use the same three figures and state visit limits and network coverage', async ({ page }) => {
  await gotoApp(page);
  const figures = await figureRows(page);
  const card = page.getByTestId('plan-card').filter({ has: page.getByRole('heading', { level: 3, name: 'Sample Copay EPO', exact: true }) });
  const epo = figures.find((f) => f.name === 'Copay EPO')!;
  await expect(card.getByTestId('plan-typical')).toHaveText(`$${epo.typical.toLocaleString('en-US')}`);
  await expect(card.getByTestId('plan-bad')).toHaveText(`$${epo.bad.toLocaleString('en-US')}`);
  await expect(card.getByTestId('plan-worst')).toHaveText(`$${epo.worst.toLocaleString('en-US')}`);
  await expect(card.getByTestId('plan-no-oon')).toContainText('No out-of-network coverage except emergencies');
  await expect(card.getByTestId('plan-visit-limits')).toContainText('visits beyond them are not covered and are not priced here');
  // The itemised years are labelled as example households, not as the typical or bad year.
  await expect(card.getByRole('button', { name: /^Line by line: two example households/ })).toContainText('Examples, not the figures above.');
});

test.describe('detailed estimate hidden by default', () => {
  test('no mode switch, care patterns, odds editor, notice or planned-care table', async ({ page }) => {
    await gotoApp(page);
    await expect(page.getByTestId('advanced')).toHaveCount(0);
    await expect(page.getByTestId('estimate-mode')).toHaveCount(0);
    await expect(page.getByTestId('mode-notice')).toHaveCount(0);
    await expect(page.getByTestId('planned-breakdown')).toHaveCount(0);
    await expect(page.locator('main')).not.toContainText(/detailed estimate|My care in detail/);
    // What the population estimate uses stays.
    await expect(page.getByTestId('expected-care')).toBeVisible();
    await expect(page.getByTestId('refine-options')).toBeVisible();
  });

  test('a workspace saved in the detailed estimate opens in the population estimate', async ({ page }) => {
    const ws = sampleWorkspace();
    ws.estimateMode = 'detailed';
    await seedStorage(page, ws);
    await gotoApp(page);
    await expect(page.getByTestId('mode-notice')).toHaveCount(0);
    await expect(page.getByTestId('verdict-headline')).toContainText('households like yours');
  });

  test('?detailed=1 makes it available again', async ({ page }) => {
    await gotoApp(page, '/?detailed=1');
    await expect(page.getByTestId('advanced')).toBeVisible();
  });
});

test('on a phone the answer is on the first screen, and the bar asks for a missing premium', async ({ page, isMobile }) => {
  if (!isMobile) {
    await gotoApp(page);
    await expect(page.getByTestId('phone-answer')).toBeHidden();
    return;
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await gotoApp(page);
  const answer = page.getByTestId('phone-answer');
  await expect(answer).toBeInViewport({ ratio: 1 });
  await expect(page.getByTestId('phone-answer-headline')).toHaveText(await page.getByTestId('verdict-headline').innerText());
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);

  await premium(page, 'Sample Value PPO').fill('');
  await expect(page.getByTestId('sticky-leader')).toContainText('Premium missing');
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(answer).toContainText('Add the premium for Sample Value PPO to see a comparison.');
});
