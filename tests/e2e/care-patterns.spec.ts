import { expect, gotoApp, openCare, openExpectedCare, pill, sampleWorkspace, test, totals } from './helpers';

// These tests also cover the detailed estimate, which is hidden unless enabled.
test.use({ detailed: true });

const WHAT_MIGHT_HAPPEN = 'What might happen (see and edit the odds)';

test('ticking a care pattern changes totals and adds its events to "What might happen"', async ({ page }) => {
  await gotoApp(page);
  await openCare(page);
  await page.getByRole('button', { name: WHAT_MIGHT_HAPPEN }).click();
  const adult1 = page.getByRole('heading', { level: 4, name: /^Adult 1/ }).locator('..');
  await expect(adult1.getByText('Starts a specialty drug this year')).toHaveCount(0);

  const before = await totals(page);
  await pill(page, 'Adult 1').click();
  // A pattern with planned care: specialist visits and labs every year.
  await page.getByRole('checkbox', { name: 'Regular specialist follow-ups' }).check();
  const epoSpecialist = sampleWorkspace().planSet.plans.find((p: { id: string }) => p.id === 'copay-epo').services.specialist.amount;
  await expect.poll(async () => (await totals(page))['Sample Copay EPO'] - before['Sample Copay EPO']).toBeGreaterThanOrEqual(3 * epoSpecialist);
  await expect(page.getByText('adds: ')).toBeVisible();

  // A pattern with an uncertain event: it appears under "What might happen" with its odds.
  await page.getByRole('checkbox', { name: 'Might start a specialty drug' }).check();
  await expect(adult1.getByText('Starts a specialty drug this year')).toBeVisible();
  await expect(adult1.getByText('(care pattern)').first()).toBeVisible();
  await expect(page.getByLabel('Starts a specialty drug this year odds')).toBeVisible();

  // Unticking removes it again.
  await page.getByRole('checkbox', { name: 'Might start a specialty drug' }).uncheck();
  await expect(adult1.getByText('Starts a specialty drug this year')).toHaveCount(0);
});

test('risk level scales the everyday odds and "Reset odds" restores them', async ({ page }) => {
  await gotoApp(page);
  await openCare(page);
  await page.getByRole('button', { name: WHAT_MIGHT_HAPPEN }).click();
  const sick = page.getByLabel('Sick visit to the doctor for Adult 1');
  const typical = Number(await sick.inputValue());
  expect(typical).toBeGreaterThan(0);

  // The level is the one expected-care control in "Who's covered".
  await openExpectedCare(page);
  const care = page.getByTestId('expected-care-adult-1');
  await care.getByRole('radio', { name: 'More than most' }).click();
  await expect(page.getByRole('heading', { level: 4, name: /Adult 1.*heavy use/i })).toBeVisible();
  expect(Number(await sick.inputValue())).toBeCloseTo(typical * 2, 2);

  await care.getByRole('radio', { name: 'Much more' }).click();
  expect(Number(await sick.inputValue())).toBeCloseTo(typical * 3, 2);

  await care.getByRole('radio', { name: 'Less than most' }).click();
  expect(Number(await sick.inputValue())).toBeCloseTo(typical / 2, 2);

  // Override, then reset: the override goes away and the level-scaled value comes back.
  await sick.fill('7');
  await expect(sick).toHaveValue('7');
  await expect(page.getByRole('button', { name: 'undo' }).first()).toBeVisible();
  await page.getByRole('button', { name: 'Reset odds' }).click();
  expect(Number(await sick.inputValue())).toBeCloseTo(typical / 2, 2);
  await expect(page.getByRole('button', { name: 'undo' })).toHaveCount(0);
});

test('editing a care pattern odds, then Reset odds, restores the defaults', async ({ page }) => {
  await gotoApp(page);
  await openCare(page);
  await pill(page, 'Adult 1').click();
  await page.getByRole('checkbox', { name: 'Might start a specialty drug' }).check();
  const odds = page.getByLabel('Starts a specialty drug this year odds');
  const original = await odds.inputValue();
  await odds.fill('90');
  await expect(odds).toHaveValue('90');
  await page.getByRole('button', { name: WHAT_MIGHT_HAPPEN }).click();
  await page.getByRole('button', { name: 'Reset odds' }).click();
  await expect(odds).toHaveValue(original);
});
