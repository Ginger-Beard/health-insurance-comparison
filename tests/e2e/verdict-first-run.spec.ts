// The answer-first verdict, the guided first run, the returning-user path and the phone summary bar.
// Uses only the bundled fictional sample.

import { banner, expect, figureRows, gotoApp, openCare, openExpectedCare, sampleWorkspace, seedStorage, simRows, test, useDetailed } from './helpers';

// These tests also cover the detailed estimate, which is hidden unless enabled.
test.use({ detailed: true });

test('the verdict names the plan cheapest for most households like yours, in population terms', async ({ page }) => {
  await gotoApp(page);
  const rows = await simRows(page);
  const headline = page.getByTestId('verdict-headline');
  // Short names drop the shared "Sample" prefix.
  const leader = rows[0].name.replace(/^Sample /, '');
  await expect(headline).toContainText(leader);
  await expect(headline).toHaveText(/(is cheapest for (about \d+ in 10|more than 9 in 10|fewer than 1 in 20) households like yours|is cheapest for virtually every household like yours|is slightly ahead of .+ for households like yours|are effectively tied for households like yours)/);
  // Three figures per plan, in the verdict's order: typical year <= bad year <= worst case.
  const figures = await figureRows(page);
  expect(figures.map((f) => f.name)).toEqual(rows.map((r) => r.name.replace(/^Sample /, '')));
  for (const f of figures) {
    expect(f.typical).toBeLessThanOrEqual(f.bad);
    expect(f.bad).toBeLessThanOrEqual(f.worst);
  }
  // "What would change this": the sample's HSA contribution (the employer minimum, $20 x 26), the
  // expected-care pointer; no price-level robustness line in the population estimate.
  const changes = page.getByTestId('verdict-changes');
  await expect(changes).toContainText('Assumes you put $520 a year into the HSA ($20 a paycheck). With nothing:');
  await expect(changes).toContainText('with the most allowed');
  await expect(page.getByTestId('verdict-care-pointer')).toContainText('say so under Who’s covered');
  await expect(page.getByTestId('verdict-change').filter({ hasText: /bills run high|typical bills/ })).toHaveCount(0);
  // The sample's EPO has no out-of-network cover while the others do.
  await expect(page.getByTestId('verdict-network')).toContainText('Copay EPO covers no out-of-network care except emergencies');
  await expect(page.locator('main')).not.toContainText(/NaN|Infinity|undefined/);
});

test('the detailed verdict names the plan with the lowest simulated average and has a robustness line', async ({ page }) => {
  await gotoApp(page);
  await useDetailed(page);
  const rows = await simRows(page);
  const headline = page.getByTestId('verdict-headline');
  await expect(headline).toContainText(rows[0].name.replace(/^Sample /, ''));
  await expect(headline).toHaveText(/(is likely to cost the least: about \$[\d,]+ in an average year, \$[\d,]+ less than |is slightly ahead of |are effectively tied)/);
  await expect(page.getByTestId('verdict-details')).toHaveText(/simulated years/);
  await expect(page.getByTestId('verdict-change').filter({ hasText: /bills/ })).toHaveText(
    /^(The answer is the same if your bills run high\.|If your bills run high, .+ comes out (slightly )?ahead(, | )by about \$[\d,]+(, which is within this estimate’s margin)?\.)$/
  );
});

test('the verdict follows the inputs', async ({ page }) => {
  await gotoApp(page);
  // Make the most expensive plan free: it should take the lead.
  const rows = await simRows(page);
  const last = rows[rows.length - 1].name;
  await page.getByLabel(`${last} premium per paycheck`).fill('0');
  await expect.poll(async () => (await simRows(page))[0].name).toBe(last);
  await expect(page.getByTestId('verdict-headline')).toContainText(last.replace(/^Sample /, ''));
});

test('a first visit shows the guided start; "Keep exploring the sample" puts it away for good', async ({ page }) => {
  await gotoApp(page);
  const intro = page.getByTestId('first-run');
  await expect(intro).toBeVisible();
  await expect(intro.getByRole('heading')).toHaveText(/fictional sample plans/);
  // The four steps are there, in order; the optional sections are collapsed with a summary.
  const steps = page.getByRole('heading', { level: 2, name: /^Step \d:/ });
  await expect(steps).toHaveText(['Step 1: Your plans', 'Step 2: Who’s covered', 'Step 3: What you pay per paycheck', 'Step 4: Taxes and HSA']);
  for (const name of [/^Does anyone expect more or less care/, /^Doctors and prescriptions/, /^Advanced: describe your care in detail/]) {
    await expect(page.getByRole('button', { name })).toHaveAttribute('aria-expanded', 'false');
  }
  await expect(page.locator('#step-taxes')).toContainText('$100,000 income');

  // Enter a plan by hand opens the editor; importing opens the file chooser for several PDFs.
  await intro.getByRole('button', { name: 'Enter a plan by hand' }).click();
  await expect(page.getByRole('dialog')).toHaveAccessibleName('Add a plan');
  await page.keyboard.press('Escape');
  const chooser = page.waitForEvent('filechooser');
  await intro.getByRole('button', { name: 'Import plan PDFs' }).click();
  expect((await chooser).isMultiple()).toBe(true);

  await intro.getByRole('button', { name: 'Keep exploring the sample' }).click();
  await expect(intro).toHaveCount(0);
  await page.reload();
  await expect(banner(page)).toHaveText(/\S/);
  await expect(page.getByTestId('first-run')).toHaveCount(0);
});

test('a returning visitor with saved data goes straight to their results, without the guided start', async ({ page }) => {
  const ws = sampleWorkspace();
  ws.planSet.name = 'Returning Set';
  await seedStorage(page, ws);
  await gotoApp(page);
  await expect(banner(page)).toHaveText('Restored from this browser.');
  await expect(page.getByTestId('first-run')).toHaveCount(0);
  await expect(page.getByTestId('verdict-headline')).toBeVisible();
  await expect(page.getByText('Returning Set: Copay EPO vs')).toBeVisible();
});

test('people are described by age and expected care; care patterns and exact counts live under Advanced', async ({ page }) => {
  await gotoApp(page);
  // Everyone's age in the coverage step, adults included; no age-group select any more.
  for (const [name, age] of [['Adult 1', '41'], ['Adult 2', '39'], ['Child 1', '8'], ['Child 2', '1']]) await expect(page.getByLabel(`Age of ${name}`)).toHaveValue(age);
  await expect(page.getByRole('combobox', { name: /age group/ })).toHaveCount(0);
  await openExpectedCare(page);
  await expect(page.getByTestId('expected-care-adult-1').getByRole('radio', { name: 'About the same' })).toHaveAttribute('aria-checked', 'true');
  await openCare(page);
  await expect(page.getByRole('checkbox', { name: 'Regular specialist follow-ups' })).toBeVisible();
  // The exact-count grid is collapsed; the sample's counts are summarised.
  const exact = page.getByRole('button', { name: /^Enter exact visits and prescriptions \(optional\)/ });
  await expect(exact).toHaveAttribute('aria-expanded', 'false');
  await expect(exact).toContainText('Holds:');
  await expect(page.getByLabel('Primary Care Visits')).toHaveCount(0);
});

test('a plan card with no planned care says so and points to the simulated range', async ({ page }) => {
  const ws = sampleWorkspace();
  for (const p of ws.household.people) {
    for (const k of Object.keys(p.usage)) if (typeof p.usage[k] === 'number') p.usage[k] = k === 'hospitalDaysPerStay' ? p.usage[k] : 0;
    p.usage.pregnancy = false;
    p.blocks = [];
  }
  ws.estimateMode = 'detailed';
  await seedStorage(page, ws);
  await gotoApp(page);
  await expect(page.getByTestId('no-planned-care').first()).toContainText('The simulated year above shows what care is likely to add.');
  await expect(page.getByTestId('plan-sim').first()).toContainText('Typical year');
});

test('on a phone, a bar shows the current leader while the results are off screen', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'phone project only');
  await gotoApp(page);
  const bar = page.getByTestId('sticky-leader');
  // At the top the answer sits above the steps, so the bar stays out of the way.
  await expect(page.getByTestId('phone-answer')).toBeInViewport();
  await expect(bar).toHaveAttribute('aria-hidden', 'true');
  // In the middle of the setup neither is on screen: the bar shows the leader.
  await page.locator('#step-premiums').scrollIntoViewIfNeeded();
  await expect(bar).toHaveAttribute('aria-hidden', 'false');
  await expect(bar).toContainText(/likely costs least|slightly ahead|about even/);
  await bar.getByRole('link', { name: 'See results' }).tap();
  await expect(bar).toHaveAttribute('aria-hidden', 'true');
});
