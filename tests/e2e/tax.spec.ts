import { expand, expect, gotoApp, openAbout, openTaxes, planCard, sampleWorkspace, savedWorkspace, seedStorage, summaryCard, test, totals, useDetailed } from './helpers';

// These tests also cover the detailed estimate, which is hidden unless enabled.
test.use({ detailed: true });

const federal = (page: import('@playwright/test').Page) => page.getByText(/^Federal [\d.]+%$/);
const state = (page: import('@playwright/test').Page) => page.getByText(/^State [\d.]+%/);

test('estimate mode shows federal, state and payroll rates from income, filing status and state', async ({ page }) => {
  await gotoApp(page);
  await openTaxes(page);
  // Taxes and HSA is its own visible step; manual rates sit behind a small link.
  await expect(page.locator('#step-taxes')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Enter tax rates myself' })).toBeVisible();
  await expect(page.getByText('State 0% (no state selected)')).toBeVisible();
  await expect(page.getByText('Social Security + Medicare 7.65%')).toBeVisible();

  await page.getByLabel('Household income').fill('250000');
  await page.getByLabel('Filing status').selectOption('single');
  await page.getByRole('combobox', { name: 'State', exact: true }).selectOption('CA');
  await expect(page.getByText(/^Federal (3[0-9]|2[0-9])(\.\d+)?%$/)).toBeVisible();
  const caState = Number((await state(page).innerText()).match(/([\d.]+)%/)![1]);
  expect(caState).toBeGreaterThan(5);
  await expect(page.getByText(/no state selected/)).toHaveCount(0);
  await expect(page.getByText(/^Combined/).first()).toBeVisible();

  // A lower income gives a lower federal rate.
  const high = Number((await federal(page).innerText()).match(/([\d.]+)%/)![1]);
  await page.getByLabel('Household income').fill('40000');
  await expect.poll(async () => Number((await federal(page).innerText()).match(/([\d.]+)%/)![1])).toBeLessThan(high);
});

test('a state with no income tax gives a 0% state rate and no HSA note', async ({ page }) => {
  await gotoApp(page);
  await openTaxes(page);
  await page.getByRole('combobox', { name: 'State', exact: true }).selectOption('TX');
  await expect(page.getByText('State 0%', { exact: true })).toBeVisible();
  await expect(page.getByText(/taxes HSA contributions/)).toHaveCount(0);
});

test('a confirmed state rule shows its note and an unconfirmed one is labelled assumed', async ({ page }) => {
  await gotoApp(page);
  await openTaxes(page);
  const stateSelect = page.getByRole('combobox', { name: 'State', exact: true });
  await stateSelect.selectOption('NJ');
  // New Jersey's rules were confirmed from a state publication: premiums, HSA contributions and FSA elections are state-taxable.
  await expect(page.getByText(/New Jersey doesn.t treat payroll-deducted premiums as pre-tax for state income tax/)).toBeVisible();
  await expect(page.getByText(/New Jersey taxes HSA contributions/)).toBeVisible();
  await expect(page.getByTestId('state-unconfirmed')).toHaveCount(0);
  // Illinois's treatment was not confirmed: the believed value is used and labelled.
  await stateSelect.selectOption('IL');
  await expect(page.getByTestId('state-unconfirmed')).toContainText('Illinois: HSA, premium and FSA treatment not confirmed from the state');
  await openAbout(page);
  await expect(page.getByTestId('about-taxes')).toContainText("Illinois's treatment of payroll-deducted premiums, HSA contributions and FSA elections is assumed (not confirmed from the state).");
  await stateSelect.selectOption('TX');
  await expect(page.getByTestId('state-unconfirmed')).toHaveCount(0);
  await expect(page.getByText(/taxes HSA contributions/)).toHaveCount(0);
});

test('an unconfirmed state shows the note and a link to its tax agency; a confirmed state does not', async ({ page }) => {
  await gotoApp(page);
  await openTaxes(page);
  const stateSelect = page.getByRole('combobox', { name: 'State', exact: true });
  await stateSelect.selectOption('CO');
  const note = page.getByTestId('state-unconfirmed');
  await expect(note).toContainText('Colorado: tax rates not confirmed from the state');
  await expect(note).toContainText('previous flat rate was 4.4%');
  // Corrections are invited with a link to the project, not a file name.
  await expect(note).toContainText('Know the right figure? Issues and corrections are welcome on the project');
  await expect(note).not.toContainText('CONTRIBUTING');
  await expect(note.getByRole('link', { name: /Issues and corrections are welcome/ })).toHaveAttribute('href', 'https://github.com/Ginger-Beard/health-insurance-comparison');
  const link = note.getByRole('link', { name: /Colorado tax agency/ });
  await expect(link).toHaveAttribute('href', /^https:\/\/tax\.colorado\.gov\//);
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', /noopener/);
  // Kansas is confirmed in every group.
  await stateSelect.selectOption('KS');
  await expect(page.getByTestId('state-unconfirmed')).toHaveCount(0);
  await expect(page.getByTestId('state-agency-link')).toHaveCount(0);
  // Every state has figures now: no "enter your state rate" path.
  await stateSelect.selectOption('GA');
  await expect(page.getByText(/No bundled figures/)).toHaveCount(0);
  await expect(page.getByText('State 4.99%', { exact: true })).toBeVisible();
  // Maintainer counts ("N of 51 state entries") are not shown to users.
  await expect(page.getByTestId('tax-freshness')).not.toContainText(/state entries/);
});

test('a workspace saved with a typed rate for a formerly unavailable state keeps it until switched', async ({ page }) => {
  const ws = sampleWorkspace();
  ws.schemaVersion = 4;
  ws.planSet.schemaVersion = 4;
  ws.household.schemaVersion = 4;
  ws.tax = { ...ws.tax, mode: 'estimate', state: 'GA', stateRate: 5 };
  delete ws.tax.localRate;
  delete ws.tax.useEnteredStateRate;
  await seedStorage(page, ws);
  await gotoApp(page);
  await openTaxes(page);
  const own = page.getByTestId('state-own-rate');
  await expect(own).toContainText('Using your rate of 5% for Georgia — bundled figures are now available.');
  await expect(page.getByText('State 5% (your entry)', { exact: true })).toBeVisible();
  const before = await totals(page);
  await own.getByRole('button', { name: 'Switch to the bundled figures' }).click();
  await expect(page.getByTestId('state-own-rate')).toHaveCount(0);
  await expect(page.getByText('State 4.99%', { exact: true })).toBeVisible();
  await savedWorkspace(page, (w) => w.schemaVersion === 10 && w.tax.useEnteredStateRate === false && w.tax.state === 'GA');
  // 4.99% after Georgia's deduction instead of a flat 5%: a little less state tax saved, so totals rise slightly.
  await expect.poll(async () => (await totals(page))['Sample Choice PPO']).toBeGreaterThanOrEqual(before['Sample Choice PPO']);
});

test('the optional local rate changes the tax saving', async ({ page }) => {
  await gotoApp(page);
  await openTaxes(page);
  await expect(page.getByLabel('Local income tax rate (percent)')).toHaveCount(0);
  const before = await totals(page);
  await page.getByRole('button', { name: 'My city or county has an income tax' }).click();
  const local = page.getByLabel('Local income tax rate (percent)');
  await local.fill('2');
  // 2% more saved on every plan's premiums: every after-tax total goes down.
  await expect.poll(async () => (await totals(page))['Sample Choice PPO']).toBeLessThan(before['Sample Choice PPO']);
  const after = await totals(page);
  for (const name of Object.keys(before)) expect(after[name]).toBeLessThan(before[name]);
  await expect(page.locator('#step-taxes')).toContainText('2% local');
  await openAbout(page);
  await expect(page.getByTestId('about-taxes')).toContainText('a 2% local income tax as you entered it');
  // A state with local wage taxes shows the hint and opens the field.
  await local.fill('0');
  await page.getByRole('combobox', { name: 'State', exact: true }).selectOption('MD');
  await expect(page.getByTestId('local-tax-hint')).toContainText('Maryland county');
  await expect(page.getByLabel('Local income tax rate (percent)')).toBeVisible();
});

/** Opens the typical-year breakdown's tax lines on a plan card and returns the card. */
async function taxLines(page: import('@playwright/test').Page, plan: string) {
  const card = planCard(page, plan);
  const toggle = card.getByRole('button', { name: /^Line by line: two example households/ });
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.click();
  const taxBtn = card.getByTestId('plan-breakdown-typical').getByRole('button', { name: 'Tax savings' });
  if ((await taxBtn.getAttribute('aria-expanded')) !== 'true') await taxBtn.click();
  return card;
}
const hsaLine = async (card: import('@playwright/test').Locator) => {
  const text = await card.getByText(/^Your HSA contributions: \$[\d,]+ × [\d.]+%$/).innerText();
  return Number(text.match(/× ([\d.]+)%/)![1]);
};

test('a state that taxes HSA contributions shows a lower HSA saving', async ({ page }) => {
  await gotoApp(page);
  await openTaxes(page);
  const stateSelect = page.getByRole('combobox', { name: 'State', exact: true });
  await stateSelect.selectOption('PA');
  const card = await taxLines(page, 'Sample HSA Saver');
  // $100,000 joint: 12% federal + 7.65% payroll + Pennsylvania's flat 3.07% = 22.72% (no bracket edge crossed).
  await expect.poll(() => hsaLine(card)).toBeCloseTo(22.72, 2);
  await stateSelect.selectOption('NJ');
  // New Jersey taxes HSA contributions: 19.65%, no state part.
  await expect.poll(() => hsaLine(card)).toBeCloseTo(19.65, 2);
});

test('a bracket edge shows up in the plan card tax arithmetic', async ({ page }) => {
  await gotoApp(page);
  await openTaxes(page);
  // Single, $70,000: federal taxable 53,400, just above the 12%/22% edge at 52,025, so the pre-tax amounts
  // are taxed partly at 22% and mostly at 12%: the effective rate sits strictly between 19.65% and 29.65%.
  await page.getByLabel('Household income').fill('70000');
  await page.getByLabel('Filing status').selectOption('single');
  const card = await taxLines(page, 'Sample HSA Saver');
  await expect.poll(() => hsaLine(card)).toBeGreaterThan(19.66);
  const rate = await hsaLine(card);
  expect(rate).toBeLessThan(29.64);
  await expect(card.getByTestId('tax-by-part')).toContainText('By tax: federal $');
  await expect(card.getByTestId('tax-by-part')).toContainText('a rate between two brackets means the amounts cross a bracket edge');
});

test('manual mode takes typed rates and changes the totals', async ({ page }) => {
  await gotoApp(page);
  await openTaxes(page);
  const before = await totals(page);
  await page.getByRole('button', { name: 'Enter tax rates myself' }).click();
  await expect(page.getByRole('button', { name: 'Estimate rates from income instead' })).toBeVisible();
  await expect(page.getByLabel('Household income')).toHaveCount(0);
  const fed = page.getByLabel('Federal %');
  const st = page.getByLabel('State %');
  const pay = page.getByLabel('Payroll %');
  await fed.fill('24');
  await st.fill('5');
  await pay.fill('7.65');
  await expect(page.getByText('Combined: 36.65%')).toBeVisible();
  await expect.poll(async () => (await totals(page))['Sample Choice PPO']).not.toBe(before['Sample Choice PPO']);

  // More tax saved on premiums means a lower total for the plan with the biggest premium.
  const low = (await totals(page))['Sample Choice PPO'];
  await fed.fill('10');
  await expect.poll(async () => (await totals(page))['Sample Choice PPO']).toBeGreaterThan(low);
});

test('turning tax savings off removes the tax column and changes the labels', async ({ page }) => {
  await gotoApp(page);
  await openTaxes(page);
  await useDetailed(page);
  const summary = summaryCard(page);
  await expand(page, 'Care you told us to expect');
  await expect(summary.locator('th', { hasText: 'Total (after tax)' })).toBeVisible();
  await expect(summary.locator('th', { hasText: 'Tax savings' })).toBeVisible();
  await expect(page.getByText('Total annual cost (after tax)').first()).toBeVisible();
  await expect(page.getByText(/after tax savings/).first()).toBeVisible();
  const before = await totals(page);

  await page.getByRole('button', { name: 'Leave out tax savings' }).click();
  await expect(summary.locator('th', { hasText: 'Tax savings' })).toHaveCount(0);
  await expect(summary.locator('th', { hasText: /^Total$/ })).toBeVisible();
  await expect(page.getByText('Total annual cost', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('Total annual cost (after tax)')).toHaveCount(0);
  await expect(page.getByText(/after tax savings/)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Enter tax rates myself' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Count them' })).toBeVisible();
  const after = await totals(page);
  // Without the tax savings every plan costs more.
  for (const name of Object.keys(before)) expect(after[name]).toBeGreaterThan(before[name]);
});

test('your own HSA contribution never exceeds the allowed maximum when the employer amount changes', async ({ page }) => {
  await gotoApp(page);
  await openTaxes(page);
  const hsa = page.getByTestId('hsa-choice');
  const max = async () => Number((await hsa.locator('label').filter({ hasText: 'The most allowed' }).innerText()).match(/\$([\d,]+) a year/)![1].replace(/,/g, ''));
  const counted = async () => Number((await page.getByTestId('hsa-summary').innerText()).match(/^Counted: \$([\d,]+)/)![1].replace(/,/g, ''));
  await hsa.getByRole('radio', { name: /^The most allowed/ }).check();
  const before = await max();
  await expect.poll(counted).toBe(before);

  // The employer puts in more, so there is less room for your own money.
  await page.getByLabel('Sample HSA Saver employer HSA per year').fill('6000');
  await expect.poll(max).toBeLessThan(before);
  await expect.poll(counted).toBeLessThanOrEqual(await max());

  // The tax saving on it is counted on the lowered amount, not the stale one.
  // Population estimate: the tax-savings arithmetic sits in the example household's breakdown.
  const card = planCard(page, 'Sample HSA Saver');
  await card.getByRole('button', { name: /^Line by line: two example households/ }).click();
  await card.getByTestId('plan-breakdown-typical').getByRole('button', { name: 'Tax savings' }).click();
  const line = await card.getByText(/^Your HSA contributions: \$[\d,]+ ×/).innerText();
  expect(Number(line.match(/\$([\d,]+)/)![1].replace(/,/g, ''))).toBeLessThanOrEqual(await max());
});

test('a plan year with no tax file of its own says which year\'s figures are used', async ({ page }) => {
  await gotoApp(page);
  await openTaxes(page);
  const freshness = page.getByTestId('tax-freshness');
  await expect(freshness).toContainText('Tax figures: 2027 federal');
  await expect(page.getByTestId('tax-sources')).toContainText('Federal figures come from the Internal Revenue Service');
  await expect(page.getByTestId('tax-sources')).not.toContainText('README');
  await openAbout(page);
  await expect(page.getByTestId('about-sources')).toContainText('Tax figures come from the IRS');
  // The survey prices and odds carry AHRQ's requested citation (the CDC rates are no longer used).
  await expect(page.getByTestId('about-citation')).toContainText('Source: Agency for Healthcare Research and Quality, Medical Expenditure Panel Survey (MEPS)');
  await expect(page.getByTestId('about-citation')).toContainText('Estimates computed by this project from MEPS public-use data.');
  await expect(freshness).not.toContainText('Using 2027 tax figures');
  await expect(page.getByTestId('about-freshness')).not.toContainText('Using 2027 tax figures');

  await page.getByLabel('Plan year', { exact: true }).fill('2028');
  await expect(freshness).toContainText('Using 2027 tax figures for a 2028 plan year.');
  await expect(page.getByTestId('about-freshness')).toContainText('Using 2027 tax figures for a 2028 plan year.');

  await page.getByLabel('Plan year', { exact: true }).fill('2027');
  await expect(freshness).not.toContainText('Using 2027 tax figures');
});

test('a couple filing jointly above the Social Security wage base is asked for their own pay, and only then', async ({ page }) => {
  await gotoApp(page);
  await openTaxes(page);
  const ownPay = page.getByTestId('own-wages');
  await page.getByLabel('Filing status').selectOption('marriedJoint');
  // Below the $192,300 wage base nothing is asked.
  await page.getByLabel('Household income').fill('150000');
  await expect(ownPay).toHaveCount(0);
  // Above it: one extra question; without an answer the household income is treated as one earner's pay (no Social Security saved).
  await page.getByLabel('Household income').fill('250000');
  await expect(ownPay).toBeVisible();
  await expect(page.getByText('Social Security + Medicare 1.45%')).toBeVisible();
  // Own pay $125,000 is under the base: Social Security 6.2% is saved again (6.2 + 1.45 = 7.65).
  await page.getByLabel('About how much of the household income is your own pay').fill('125000');
  await expect(page.getByText('Social Security + Medicare 7.65%')).toBeVisible();
  await savedWorkspace(page, (w) => w.tax.ownWages === 125000);
  // More than the household income is clamped to it.
  await page.getByLabel('About how much of the household income is your own pay').fill('300000');
  await savedWorkspace(page, (w) => w.tax.ownWages === 250000);
  // A single filer has one earner: the question goes away.
  await page.getByLabel('Filing status').selectOption('single');
  await expect(ownPay).toHaveCount(0);
});
