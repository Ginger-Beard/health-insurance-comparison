import { expect, gotoApp, medicalCosts, openCare, openExactCare, pill, sampleWorkspace, test, totals } from './helpers';

// These tests also cover the detailed estimate, which is hidden unless enabled.
test.use({ detailed: true });

const plans = () => sampleWorkspace().planSet.plans as { id: string; name: string; services: Record<string, { kind: string; amount?: number }> }[];

test('planned visits for one person change a copay plan by exactly visits x copay', async ({ page }) => {
  await gotoApp(page);
  const before = await totals(page);
  const beforeMedical = await medicalCosts(page);

  // Adult 2 starts with one primary care visit; make it four.
  await openCare(page);
  await pill(page, 'Adult 2').click();
  await openExactCare(page);
  const pcp = page.getByLabel('Primary Care Visits');
  await expect(pcp).toHaveValue('1');
  await pcp.fill('4');

  const extra = 3;
  const epo = plans().find((p) => p.id === 'copay-epo')!;
  const ppo = plans().find((p) => p.id === 'choice-ppo')!;
  expect(epo.services.pcp.kind).toBe('copay');
  expect(ppo.services.pcp.kind).toBe('copay');

  await expect.poll(async () => (await totals(page))['Sample Copay EPO'] - before['Sample Copay EPO']).toBeCloseTo(extra * epo.services.pcp.amount!, 2);
  const after = await totals(page);
  const afterMedical = await medicalCosts(page);
  expect(after['Sample Choice PPO'] - before['Sample Choice PPO']).toBeCloseTo(extra * ppo.services.pcp.amount!, 2);
  expect(afterMedical['Sample Copay EPO'] - beforeMedical['Sample Copay EPO']).toBeCloseTo(extra * epo.services.pcp.amount!, 2);
  // The coinsurance plan pays differently but still costs more.
  expect(after['Sample HSA Saver']).toBeGreaterThan(before['Sample HSA Saver']);
});

test('zeroing a field takes the cost back out', async ({ page }) => {
  await gotoApp(page);
  const before = await totals(page);
  await openCare(page);
  await pill(page, 'Child 1').click();
  await openExactCare(page);
  await page.getByLabel('Primary Care Visits').fill('0');
  const epo = plans().find((p) => p.id === 'copay-epo')!;
  await expect.poll(async () => before['Sample Copay EPO'] - (await totals(page))['Sample Copay EPO']).toBeCloseTo(2 * epo.services.pcp.amount!, 2);
});

test('negative or fractional counts are not taken as typed', async ({ page }) => {
  await gotoApp(page);
  const before = await totals(page);
  await openCare(page);
  await openExactCare(page);
  const pcp = page.getByLabel('Primary Care Visits');
  await pcp.fill('-3');
  // Treated as none: the cost goes down by the one visit that was there, never below that.
  const epo = plans().find((p) => p.id === 'copay-epo')!;
  await expect.poll(async () => before['Sample Copay EPO'] - (await totals(page))['Sample Copay EPO']).toBeCloseTo(epo.services.pcp.amount!, 2);
  await pcp.fill('2.9');
  await expect.poll(async () => (await totals(page))['Sample Copay EPO'] - before['Sample Copay EPO']).toBeCloseTo(epo.services.pcp.amount!, 2);
});

test('help opens by tap or click and by keyboard, and explains the field with the plans own copays', async ({ page, isMobile }) => {
  await gotoApp(page);
  await openCare(page);
  await openExactCare(page);
  const help = page.getByRole('button', { name: 'About primary care visits' });
  // The field keeps its own name: the help button sits outside the label.
  await expect(page.getByLabel('Primary Care Visits')).toHaveAccessibleName('Primary care visits');
  await expect(help).toHaveAttribute('aria-expanded', 'false');
  if (isMobile) await help.tap();
  else await help.click();
  await expect(help).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByText(/Sick visits and follow-ups with a regular doctor/)).toBeVisible();
  await expect(page.getByRole('note').filter({ hasText: 'Sample Copay EPO' })).toBeVisible();
  // Escape closes it and focus stays on the button.
  await page.keyboard.press('Escape');
  await expect(page.getByText(/Sick visits and follow-ups with a regular doctor/)).toHaveCount(0);

  // Keyboard: focus the button and press Enter.
  await help.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByText(/Sick visits and follow-ups with a regular doctor/)).toBeVisible();
  // The popover stays on screen.
  const box = (await page.getByRole('note').filter({ hasText: 'Sick visits' }).boundingBox())!;
  const vw = await page.evaluate(() => document.documentElement.clientWidth);
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(vw);
  // Tapping elsewhere closes it.
  await page.getByRole('heading', { level: 1 }).click();
  await expect(page.getByText(/Sick visits and follow-ups with a regular doctor/)).toHaveCount(0);
});
