import type { Page } from '@playwright/test';
import { expand, expect, gotoApp, oddsCard, summaryRows, test } from './helpers';

// These tests also cover the detailed estimate, which is hidden unless enabled.
test.use({ detailed: true });

const lineChart = (page: Page) => page.getByRole('img', { name: /^Line chart of total annual cost/ });

/** Hover with a mouse on desktop, tap on a touch device. */
async function pointAt(page: Page, rect: ReturnType<Page['locator']>, fx: number, isMobile: boolean) {
  const box = (await rect.boundingBox())!;
  const x = box.x + box.width * fx;
  const y = box.y + box.height / 2;
  if (isMobile) await page.touchscreen.tap(x, y);
  else await page.mouse.move(x, y);
}

test('three charts and a table render for the sample', async ({ page, isMobile }) => {
  await gotoApp(page);
  const odds = oddsCard(page);
  const plans = (await summaryRows(page)).length;

  // 1. Bars: the shares of "cheapest" add up to about 100%.
  const bars = odds.getByRole('list').filter({ hasText: 'average year' }).getByRole('listitem');
  await expect(bars).toHaveCount(plans);
  const shares = (await bars.allInnerTexts()).map((t) => Number(/([\d.]+)%\s*$/.exec(t.trim())![1]));
  const sum = shares.reduce((a, b) => a + b, 0);
  expect(sum).toBeGreaterThan(98);
  expect(sum).toBeLessThan(102);
  expect(shares).toEqual([...shares].sort((a, b) => b - a));

  // 2. Line chart: one path per plan, and a tooltip on hover / tap.
  const chart = lineChart(page);
  await expect(chart.locator('polyline')).toHaveCount(plans);
  await expect(page.getByText(/^Year at the \d+(st|nd|rd|th) percentile/)).toHaveCount(0);
  const hit = chart.locator('rect').last();
  await hit.scrollIntoViewIfNeeded();
  await pointAt(page, hit, 0.5, isMobile);
  const tip = page.getByText(/^Year at the \d+(st|nd|rd|th) percentile — about \$[\d,]+ of care before insurance/);
  await expect(tip).toBeVisible();
  const tipBox = tip.locator('..');
  for (const name of ['Copay EPO', 'Choice PPO', 'Value PPO', 'HSA Saver']) await expect(tipBox).toContainText(name);
  await expect(chart.locator('circle')).toHaveCount(plans * 2); // end-of-line dots + hover dots
  // The tooltip follows the pointer: the percentile changes from left to right.
  const mid = await tip.innerText();
  await pointAt(page, hit, 0.05, isMobile);
  await expect(tip).not.toHaveText(mid);

  // 3. Range chart: one svg per plan.
  await expect(page.getByRole('img', { name: /typical \$[\d,]+, most years/ })).toHaveCount(plans);

  // 4. Table (one click away): one row per plan, sorted by "cheapest in".
  await expand(page, 'All simulated figures');
  const rows = odds.getByRole('table').locator('tbody tr');
  await expect(rows).toHaveCount(plans);
});

test('charts contain no NaN or Infinity', async ({ page }) => {
  await gotoApp(page);
  const html = await oddsCard(page).evaluate((el) => el.innerHTML);
  expect(html).not.toMatch(/NaN|Infinity|undefined/);
});

test('with a single plan the odds section still makes sense', async ({ page }) => {
  await gotoApp(page);
  page.on('dialog', (d) => void d.accept());
  for (const name of ['Sample Copay EPO', 'Sample Choice PPO', 'Sample Value PPO']) {
    await page.getByRole('button', { name: `Remove ${name}`, exact: true }).click();
  }
  await expect(page.getByRole('button', { name: /^Remove / })).toBeDisabled();
  const rows = await summaryRows(page);
  expect(rows).toHaveLength(1);
  await expect(page.getByText('Lowest', { exact: true })).toHaveCount(0);
  await expand(page, 'More detail: average year');
  await expect(page.getByText('Only one plan is loaded; add another to compare.')).toBeVisible();

  const odds = oddsCard(page);
  const bars = odds.getByRole('list').filter({ hasText: 'average year' }).getByRole('listitem');
  await expect(bars).toHaveCount(1);
  await expect(bars.first()).toContainText('100%');
  await expect(lineChart(page).locator('polyline')).toHaveCount(1);
  await expect(odds.getByText(/is cheapest in every simulated year/)).toBeVisible();
  await expect(page.getByTestId('verdict-headline')).toHaveText(/^Sample HSA Saver would cost about \$[\d,]+ in an average year\.$|^HSA Saver would cost about/);
  await expand(page, 'All simulated figures');
  await expect(odds.getByRole('table').locator('tbody tr')).toHaveCount(1);
  await expect(odds.getByRole('table').locator('tbody tr').first()).toContainText('100%');
  const html = await odds.evaluate((el) => el.innerHTML);
  expect(html).not.toMatch(/NaN|Infinity|undefined/);
  await expect(page.getByRole('heading', { level: 3, name: 'HSA Saver' }).or(page.getByRole('heading', { level: 3, name: 'Sample HSA Saver' }))).toHaveCount(1);
});
