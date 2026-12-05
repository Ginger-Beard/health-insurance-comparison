import * as fs from 'node:fs';
import type { Page } from '@playwright/test';
import { expand, expect, gotoApp, money, openAbout, openOdds, openPrices, sampleWorkspace, savedWorkspace, simRows, summaryCard, test, useDetailed, openSavedData } from './helpers';

// These tests also cover the detailed estimate, which is hidden unless enabled.
test.use({ detailed: true });

// Survey prices at two levels, the optional anchor question, provenance labels, the odds markers
// and the migration of old (schema version 1) workspaces with a flat `prices` object. All of this
// belongs to the detailed estimate (the population estimate has no price levels).

const levelButton = (page: Page, name: 'Typical bills' | 'High bills') => summaryCard(page).getByRole('button', { name, exact: true });
const means = async (page: Page) => Object.fromEntries((await simRows(page)).map((r) => [r.name, r.mean]));

test('the Typical / High bills control changes the totals and the robustness line', async ({ page }) => {
  await gotoApp(page);
  // Not shown in the population estimate.
  await expect(levelButton(page, 'Typical bills')).toHaveCount(0);
  await useDetailed(page);
  await expand(page, 'More detail: average year');
  await expect(levelButton(page, 'Typical bills')).toHaveAttribute('aria-pressed', 'true');
  // The robustness sentence is one of the "What would change this" lines.
  const robustness = page.getByTestId('verdict-change').filter({ hasText: /bills/ });
  await expect(robustness).toHaveText(/^(The answer is the same if your bills run high\.|If your bills run high, .+ comes out ahead by about \$[\d,]+\.)$/);
  const typical = await means(page);

  await levelButton(page, 'High bills').click();
  await expect(levelButton(page, 'High bills')).toHaveAttribute('aria-pressed', 'true');
  await expect(robustness).toHaveText(/^(The answer is the same with typical bills\.|With typical bills, .+ comes out ahead by about \$[\d,]+\.)$/);
  await expect.poll(async () => JSON.stringify(await means(page))).not.toBe(JSON.stringify(typical));
  const high = await means(page);
  // High prices never lower a plan's average year, and raise at least one.
  for (const name of Object.keys(typical)) expect(high[name]).toBeGreaterThanOrEqual(typical[name]);
  expect(Object.keys(typical).some((n) => high[n] > typical[n])).toBe(true);

  // The choice is saved and survives a reload.
  await savedWorkspace(page, (ws) => ws.priceLevel === 'high');
  await page.reload();
  await expand(page, 'More detail: average year');
  await expect(levelButton(page, 'High bills')).toHaveAttribute('aria-pressed', 'true');

  // Plan cards follow the selected level (their planned-care total moves back with it).
  const card = page.getByTestId('plan-card').first();
  const totalAtHigh = money(await card.getByText(/^Total annual cost/).locator('..').innerText());
  await levelButton(page, 'Typical bills').click();
  await expect.poll(async () => money(await card.getByText(/^Total annual cost/).locator('..').innerText())).toBeLessThanOrEqual(totalAtHigh);
});

test('the anchor question changes visit prices and totals and shows where each price came from', async ({ page }) => {
  await gotoApp(page);
  await useDetailed(page);
  await openPrices(page);
  const anchor = page.getByTestId('anchor-question');
  await expect(anchor).toContainText('What did a regular doctor visit cost you before insurance? (optional)');

  // Before: survey figures with provenance; defaults labelled.
  await expect(page.getByTestId('price-source-pcp')).toContainText('Survey, national: median visit / average visit');
  await expect(page.getByTestId('price-source-urgentCare')).toContainText('Unsourced default (the survey has no urgent-care setting)');
  await expect(page.getByTestId('price-source-labXray')).toContainText('Unsourced default');
  const specBefore = await page.getByTestId('price-levels-specialist').innerText();
  const echoBefore = await page.getByTestId('price-levels-echo').innerText();
  const before = await means(page);

  await page.getByLabel('What a regular doctor visit cost you before insurance').fill('400');
  await expect(page.getByTestId('price-levels-pcp')).toHaveText('$400 at both levels');
  await expect(page.getByTestId('price-source-pcp')).toHaveText('Your visit cost');
  await expect(page.getByTestId('price-source-specialist')).toContainText('Scaled from your visit cost');
  await expect(page.getByTestId('price-source-urgentCare')).toContainText('Scaled from your visit cost');
  await expect(page.getByTestId('price-levels-specialist')).not.toHaveText(specBefore);
  await expect(page.getByTestId('anchor-effect')).toContainText('Tests, hospital and drug prices are unchanged.');
  // Tests are untouched.
  await expect(page.getByTestId('price-levels-echo')).toHaveText(echoBefore);
  await expect(page.getByTestId('price-source-echo')).toContainText('Survey');
  // Totals move.
  await expect.poll(async () => JSON.stringify(await means(page))).not.toBe(JSON.stringify(before));

  // An own figure wins over everything (here over the anchor scaling) and is labelled.
  await page.getByLabel('Specialist visit: your own figure').fill('333');
  await expect(page.getByTestId('price-levels-specialist')).toHaveText('$333 at both levels');
  await expect(page.getByTestId('price-source-specialist')).toHaveText('Your own figure');
  await savedWorkspace(page, (ws) => ws.priceBasis?.anchorVisit === 400 && ws.priceBasis?.overrides?.specialist === 333);

  // "About this estimate" says what the anchor did.
  await openAbout(page);
  await expect(page.getByTestId('about-survey')).toContainText('Your regular doctor visit cost ($400) is used for primary care at both levels');

  // Clearing goes back to the survey.
  await page.getByRole('button', { name: 'Back to survey prices' }).click();
  await expect(page.getByTestId('price-source-pcp')).toContainText('Survey');
  await expect(page.getByLabel('What a regular doctor visit cost you before insurance')).toHaveValue('');
});

test('choosing a state uses its census region for prices', async ({ page }) => {
  await gotoApp(page);
  await openPrices(page);
  await expect(page.getByTestId('price-region')).toContainText('National figures.');
  await page.getByLabel('Region:').selectOption('IL');
  await expect(page.getByTestId('price-region')).toContainText('Midwest census region');
  await expect(page.getByTestId('price-source-pcp')).toContainText('Survey, Midwest');
  // Childbirth has too few regional cases: national, labelled.
  await expect(page.getByTestId('price-source-delivery')).toContainText('national (too few or too uncertain Midwest cases)');
  // Prescription bands were never broken down by region: said so, not "too few".
  await expect(page.getByTestId('price-source-rxGeneric')).toContainText('national (not estimated by region)');
});

test('an old-format workspace imports with hand-entered prices kept as overrides', async ({ page }, testInfo) => {
  const old = sampleWorkspace();
  old.schemaVersion = 1;
  old.planSet.schemaVersion = 1;
  old.household.schemaVersion = 1;
  delete old.priceBasis;
  delete old.priceLevel;
  delete old.estimateMode;
  // The version-1 built-in defaults, with two prices changed by hand.
  old.prices = { pcp: 150, specialist: 275, telehealth: 80, urgentCare: 200, emergencyRoom: 2500, inpatientPerDay: 4000, outpatientSurgery: 8000, mentalHealth: 150, physicalTherapy: 120, chiroAcupuncture: 75, labXray: 100, echo: 1200, imaging: 1750, rxGeneric: 20, rxPreferred: 300, rxNonPreferred: 450, rxSpecialty: 5000, delivery: 10000 };
  const file = testInfo.outputPath('old-workspace.json');
  fs.writeFileSync(file, JSON.stringify(old));

  await gotoApp(page);
  const chooser = page.waitForEvent('filechooser');
  await openSavedData(page);
  await page.getByRole('button', { name: 'Open saved file', exact: true }).click();
  await (await chooser).setFiles(file);
  await expect(page.getByRole('status').filter({ hasText: 'Imported' })).toContainText('Imported old-workspace.json.');
  // Migration details stay out of the way: one friendly line.
  await expect(page.getByText('This file was saved by an older version and has been updated.')).toBeVisible();
  await expect(page.getByText(/older price format/)).toHaveCount(0);

  await openPrices(page);
  await expect(page.getByTestId('price-levels-specialist')).toHaveText('$275 at both levels');
  await expect(page.getByTestId('price-source-specialist')).toHaveText('Your own figure');
  await expect(page.getByTestId('price-levels-imaging')).toHaveText('$1,750 at both levels');
  // Values equal to the old defaults were dropped: the survey applies.
  await expect(page.getByTestId('price-source-pcp')).toContainText('Survey');
  // Hand-entered prices are detailed inputs, so the old file opens in the detailed estimate.
  await expect(page.getByTestId('mode-notice')).toBeVisible();
  const saved = await savedWorkspace(page, (ws) => ws.schemaVersion === 10 && !!ws.priceBasis);
  expect(saved.estimateMode).toBe('detailed');
  expect(saved.priceBasis).toEqual({ overrides: { specialist: 275, imaging: 1750 } });
  expect(saved.prices).toBeUndefined();
});

test('everyday odds show a survey or default marker', async ({ page }) => {
  await gotoApp(page);
  await openOdds(page);
  const odds = page.getByTestId('odds-events');
  const markers = odds.getByTestId('odds-source');
  await expect(markers.filter({ hasText: /^survey/ }).first()).toBeVisible();
  await expect(markers.filter({ hasText: /^default/ }).first()).toBeVisible();
  // Urgent care is the unsourced one; ER and sick visits come from the survey.
  const marker = (key: string) => odds.getByTestId(`odds-row-${key}`).first().getByTestId('odds-source');
  await expect(marker('urgent')).toContainText('default');
  await expect(marker('sick')).toContainText('survey');
  await expect(marker('er')).toContainText('survey');
  await expect(odds.getByTestId('odds-row-er').first()).toContainText('ER visit, not admitted');
});
