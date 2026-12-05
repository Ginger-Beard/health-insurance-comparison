import { expect, figureRows, gotoApp, openTaxes, planCard, sampleWorkspace, savedWorkspace, seedStorage, test } from './helpers';

// Second review (schema 10): questions asked only when their answer can change the result, the
// after-tax premium checkbox, the per-plan employer HSA minimum, the HSA choice without tax
// savings, and the federal out-of-pocket limit note with its grandfathered checkbox.

test('the retirement-savings question appears only near the Social Security wage base', async ({ page }) => {
  await gotoApp(page);
  await openTaxes(page);
  const question = page.getByTestId('retirement-deferrals');
  // The sample: married filing jointly at $100,000, far from either payroll-tax line.
  await expect(question).toHaveCount(0);
  await page.getByLabel('Filing status').selectOption('single');
  const income = page.getByLabel('Household income (per year)');
  await income.fill('180000');
  await income.press('Tab');
  // $180,000 single: a deferral up to the legal maximum moves the wages across the $192,300 wage base.
  await expect(question).toBeVisible();
  await expect(question).toContainText('How much do you put in a 401(k), 403(b) or similar from your pay each year? Social Security and Medicare tax still apply to it.');
  const field = page.getByLabel('Yearly 401(k), 403(b) or similar contributions from your pay');
  await field.fill('20000');
  await field.press('Tab');
  await savedWorkspace(page, (ws) => ws.tax.retirementDeferrals === 20000);
  // Far below the line again: the question goes away once it is cleared.
  await field.fill('');
  await field.press('Tab');
  await income.fill('90000');
  await income.press('Tab');
  await expect(question).toHaveCount(0);
});

test('at 65 and over one Medicare question replaces the note; "yes" removes the HSA money', async ({ page }) => {
  await gotoApp(page);
  await openTaxes(page);
  await expect(page.getByTestId('medicare-question')).toHaveCount(0);
  await page.getByLabel('Age of Adult 1').fill('67');
  const q = page.getByTestId('medicare-question');
  await expect(q).toContainText('Will you be on Medicare (including Part A) during 2027?');
  await expect(page.getByTestId('hsa-summary')).toBeVisible();
  await q.getByRole('radio', { name: 'Yes', exact: true }).check();
  await expect(page.getByTestId('medicare-line')).toContainText("On Medicare you can't put money in an HSA");
  await expect(page.getByTestId('hsa-summary')).toHaveCount(0);
  await savedWorkspace(page, (ws) => ws.tax.onMedicare === true);
  // Kept: the FSA grace-period note.
  await expect(page.getByTestId('note-fsa-grace')).toBeVisible();
});

test('the after-tax premium checkbox is saved and raises every plan\'s worst case by the tax premiums no longer save', async ({ page }) => {
  await gotoApp(page);
  const worst = async () => Object.fromEntries((await figureRows(page)).map((r) => [r.name, r.worst]));
  await expect(page.getByTestId('figures-row').first()).toBeVisible();
  const before = await worst();
  const box = page.getByTestId('premiums-after-tax').getByRole('checkbox');
  await expect(box).not.toBeChecked();
  await box.check();
  await savedWorkspace(page, (ws) => ws.tax.premiumsAfterTax === true);
  await expect.poll(async () => Object.entries(await worst()).every(([k, v]) => v > before[k])).toBe(true);
});

test('the employer HSA minimum is per plan and saved on the plan', async ({ page }) => {
  await gotoApp(page);
  // Only the HSA plan with employer money has the field.
  await expect(page.getByTestId(/^employer-hsa-minimum-/)).toHaveCount(1);
  const min = page.getByLabel("Sample HSA Saver: minimum you must put in your HSA per paycheck to get the employer's money");
  await min.fill('30');
  await min.press('Tab');
  const ws = await savedWorkspace(page, (w) => w.planSet.plans.some((p: { id: string; employerHsaMinPerPaycheck?: { family?: number } }) => p.id === 'hsa-saver' && p.employerHsaMinPerPaycheck?.family === 30));
  expect(ws.tax.employerHsaMinPerPaycheck.family).toBe(20);
  // 30 x 26 = 780.
  await expect(page.getByTestId('hsa-summary')).toContainText('Counted: $780 a year ($30 a paycheck)');
});

test('the HSA choice stays visible when tax savings are left out (employer money still depends on it)', async ({ page }) => {
  await gotoApp(page);
  await openTaxes(page);
  await page.getByRole('button', { name: 'Leave out tax savings' }).click();
  await expect(page.getByRole('button', { name: 'Count them' })).toBeVisible();
  const hsa = page.getByTestId('hsa-choice');
  await expect(hsa).toBeVisible();
  await expect(page.getByTestId('hsa-effect')).toContainText('the employer money it unlocks still lowers');
  await hsa.getByRole('radio', { name: 'Nothing', exact: true }).check();
  await expect(page.getByTestId('hsa-forfeit')).toBeVisible();
});

test('a plan maximum above the federal limit gets a note and a grandfathered checkbox', async ({ page }) => {
  const ws = sampleWorkspace();
  const epo = ws.planSet.plans[0];
  expect(epo.name).toBe('Sample Copay EPO');
  epo.oopMaxIndividual = 13000;
  epo.oopMaxFamily = 26000;
  await seedStorage(page, ws);
  await gotoApp(page);
  const card = planCard(page, 'Sample Copay EPO');
  const note = card.getByTestId('federal-limit-note');
  await expect(note).toContainText("This plan's out-of-pocket maximums are above the 2027 federal limits of $12,000 for one person and $24,000 for a family; the estimate uses those limits.");
  await expect(card.getByTestId('plan-oop-max')).toHaveText('$24,000');
  await note.getByRole('checkbox', { name: 'This plan is grandfathered (exempt from the federal limit)' }).check();
  await expect(note).toContainText('It is marked grandfathered (exempt)');
  await expect(card.getByTestId('plan-oop-max')).toHaveText('$26,000');
  await savedWorkspace(page, (w) => w.planSet.plans[0].grandfathered === true);
  // Family of four: the household limit is min(26,000, 4 x 13,000) = 26,000 once exempt (above).
  // Other plans are within the limit: no note.
  await expect(planCard(page, 'Sample Choice PPO').getByTestId('federal-limit-note')).toHaveCount(0);
});
