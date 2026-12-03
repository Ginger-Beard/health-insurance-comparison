// "About this estimate": built from the loaded plans' SBC details and the tax settings.
// Uses only the fictional sample plans and the synthetic SBC fixtures.

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { editor, expect, gotoApp, keepSamplePlans, openAbout, openTaxes, planCard, savedWorkspace, test } from './helpers';
import { parseSbcPlainText } from '../../lib/sbc/layout';
import { renderSbcPdf } from '../sbc/pdf-fixture';

const FIXTURE = path.join(__dirname, '../sbc/fixtures/northwind-gold-ppo.txt');
let sbcPdf: Buffer;
test.beforeAll(() => {
  sbcPdf = Buffer.from(renderSbcPdf(parseSbcPlainText(fs.readFileSync(FIXTURE, 'utf8'))).bytes);
});

const about = (page: Page) => page.getByTestId('about-estimate');
/** A collapsed group, opened. */
async function group(page: Page, id: string): Promise<Locator> {
  const g = page.getByTestId(`about-${id}`);
  await g.locator('summary').click();
  await expect(g).toHaveAttribute('open', '');
  return g;
}

test('the section is built from the sample plans and their SBC details', async ({ page }) => {
  await gotoApp(page);
  await openAbout(page);
  const a = about(page);
  await expect(a.getByRole('heading', { name: /This is an estimate only/ })).toBeVisible();
  await expect(a.getByTestId('about-family')).toHaveText(/^Family coverage is embedded on every plan:/);
  await expect(a.getByText('When in doubt, ask your benefits administrator.')).toBeVisible();

  // Groups start collapsed and show counts.
  const oonGroup = page.getByTestId('about-outOfNetwork');
  await expect(oonGroup.locator('summary')).toHaveText('Out-of-network care (4)');
  await expect(oonGroup).not.toHaveAttribute('open', '');
  await expect(page.getByTestId('about-services').locator('summary')).toHaveText(/^Services the calculator doesn't price \(\d+\)$/);

  const oon = await group(page, 'outOfNetwork');
  await expect(oon.getByText('Sample Copay EPO: Not covered except emergencies')).toBeVisible();
  await expect(oon.getByText(/^Sample Choice PPO: Usually 35% coinsurance after a separate \$2,400 individual \/ \$4,800 family deductible/)).toBeVisible();

  const services = await group(page, 'services');
  await expect(services.getByText('Durable medical equipment', { exact: true })).toBeVisible();
  await expect(services.getByText('Sample Copay EPO: $30 copay/visit (limited to 60 visits per year)')).toBeVisible();

  const excluded = await group(page, 'excluded');
  await expect(excluded.getByText(/^Every plan: cosmetic surgery/)).toBeVisible();
  await expect(excluded.getByText('Sample Copay EPO also excludes: acupuncture')).toBeVisible();

  // No generic fallback: every sample plan has SBC details. The old "X cover none" wording is gone.
  await expect(page.getByTestId('about-noSbc')).toHaveCount(0);
  await expect(a.getByText(/cover none/)).toHaveCount(0);

  // The plan card notes include the SBC's coverage examples.
  const card = planCard(page, 'Sample Copay EPO');
  await card.getByRole('button', { name: /^Notes for this plan/ }).click();
  await expect(card.getByText('SBC coverage example, having a baby: $12,700 total cost, you pay $1,880.')).toBeVisible();
});

test('importing a synthetic SBC adds its out-of-network line, exclusions and details; they survive save, edit and duplicate', async ({ page }) => {
  await gotoApp(page);
  await openAbout(page);
  await page.getByTestId('sbc-file-input').setInputFiles({ name: 'synthetic-sbc.pdf', mimeType: 'application/pdf', buffer: sbcPdf });
  const dlg = editor(page);
  await expect(dlg).toBeVisible({ timeout: 20_000 });
  const name = await dlg.getByLabel('Plan name').inputValue();

  // The editor shows the read-only SBC details.
  await dlg.getByRole('button', { name: 'Show every field' }).click();
  await expect(dlg.getByRole('heading', { name: 'From the SBC' })).toBeVisible();
  await dlg.getByText(/^Show what the SBC says/).click();
  await expect(dlg.getByText('Weight loss programs', { exact: true })).toBeVisible();
  await dlg.getByLabel('Employee + Family: premium per paycheck').fill('275');
  await dlg.getByRole('button', { name: 'Add plan' }).click();
  await expect(dlg).toHaveCount(0);
  // The first import replaces the sample plans; put them back to compare against them.
  await keepSamplePlans(page);

  const oon = await group(page, 'outOfNetwork');
  await expect(oon.getByText(`${name}: Usually 40% coinsurance after a separate $3,000 individual / $6,000 family deductible; out-of-pocket limit $13,000 individual / $26,000 family. Not covered out-of-network: prescription drugs, children's eye exam.`)).toBeVisible();

  // Its exclusion list is shorter than the sample plans', so the shared line shrinks and the
  // sample plans' extras are called out.
  const excluded = await group(page, 'excluded');
  await expect(excluded.getByText('Every plan: cosmetic surgery, dental care (Adult), long-term care, private-duty nursing, routine foot care, weight loss programs')).toBeVisible();
  await expect(excluded.getByText('Sample Copay EPO, Sample Choice PPO, Sample Value PPO and Sample HSA Saver also exclude: hearing aids')).toBeVisible();
  const other = await group(page, 'otherCovered');
  // Its other covered services are worded differently from the sample plans', so nothing is shared (no "also").
  await expect(other.getByText(new RegExp(`^${name} lists: .*hearing aids \\(one pair every 36 months\\)`))).toBeVisible();

  // Saved with the plan.
  const ws = await savedWorkspace(page, (w) => w.planSet.plans.some((p: { name: string; sbc?: unknown }) => p.name === name && p.sbc));
  const saved = ws.planSet.plans.find((p: { name: string }) => p.name === name);
  expect(saved.sbc.outOfNetwork).toEqual({ covered: true, emergencyCovered: true, deductibleIndividual: 3000, deductibleFamily: 6000, oopMaxIndividual: 13000, oopMaxFamily: 26000, typicalCoinsurance: 0.4, note: "Not covered out-of-network: prescription drugs, children's eye exam." });

  // Editing another field keeps the block; duplicating copies it.
  await page.getByRole('button', { name: `Edit ${name}`, exact: true }).click();
  await editor(page).getByLabel('Deductible: family').fill('3100');
  await editor(page).getByRole('button', { name: 'Save changes' }).click();
  await savedWorkspace(page, (w) => w.planSet.plans.some((p: { name: string; deductibleFamily: number; sbc?: { excludedServices?: string[] } }) => p.name === name && p.deductibleFamily === 3100 && p.sbc?.excludedServices?.length === 6));
  await page.getByRole('button', { name: `Duplicate ${name}`, exact: true }).click();
  await expect(editor(page).getByRole('heading', { name: 'From the SBC' })).toBeVisible();
  await editor(page).getByRole('button', { name: 'Add plan' }).click();
  await savedWorkspace(page, (w) => w.planSet.plans.some((p: { name: string; sbc?: unknown }) => p.name === `${name} (copy)` && p.sbc));

  // "Remove SBC details" drops the block: the plan falls back to the generic line.
  await page.getByRole('button', { name: `Edit ${name}`, exact: true }).click();
  await editor(page).getByRole('button', { name: 'Remove SBC details' }).click();
  await expect(editor(page).getByRole('heading', { name: 'From the SBC' })).toHaveCount(0);
  await editor(page).getByRole('button', { name: 'Save changes' }).click();
  const fallback = await group(page, 'noSbc');
  await expect(fallback.getByText(`${name}: no SBC details loaded. Import its SBC to see what it says about out-of-network care, equipment, home health and exclusions.`)).toBeVisible();
  await savedWorkspace(page, (w) => w.planSet.plans.some((p: { name: string; sbc?: unknown }) => p.name === name && !p.sbc));
});

test('a plan added by hand gets the generic fallback', async ({ page }) => {
  await gotoApp(page);
  await openAbout(page);
  await page.getByRole('button', { name: 'Add a plan' }).click();
  const dlg = editor(page);
  await dlg.getByLabel('Plan name').fill('Hand Entered HMO');
  await dlg.getByLabel('Deductible: individual').fill('800');
  await dlg.getByLabel('Deductible: family').fill('1600');
  await dlg.getByLabel('Out-of-pocket max: individual').fill('3000');
  await dlg.getByLabel('Out-of-pocket max: family').fill('6000');
  await expect(dlg.getByRole('heading', { name: 'From the SBC' })).toHaveCount(0);
  await dlg.getByRole('button', { name: 'Add plan' }).click();
  await expect(dlg).toHaveCount(0);
  await keepSamplePlans(page);

  const fallback = await group(page, 'noSbc');
  await expect(page.getByTestId('about-noSbc').locator('summary')).toHaveText('Plan without SBC details (1)');
  await expect(fallback.getByText('Hand Entered HMO: no SBC details loaded. Import its SBC to see what it says about out-of-network care, equipment, home health and exclusions.')).toBeVisible();
  await expect(fallback.getByText(/^For Hand Entered HMO: durable medical equipment, home health care, ambulance rides/)).toBeVisible();
  const oon = await group(page, 'outOfNetwork');
  // A new plan has no out-of-network coverage by default, so it is grouped with the EPO.
  await expect(oon.getByText('Sample Copay EPO and Hand Entered HMO: Not covered except emergencies')).toBeVisible();
  await expect(page.getByTestId('about-outOfNetwork').locator('summary')).toHaveText('Out-of-network care (5)');
});

test('the tax paragraph follows the tax settings', async ({ page }) => {
  await gotoApp(page);
  await openAbout(page);
  const taxes = page.getByTestId('about-taxes');
  await expect(taxes).toContainText('are worked out exactly for a $100,000 household income (married filing jointly, no state selected)');
  await expect(taxes).toContainText("Assumed: the income is one earner's wages; no tax credits or itemized deductions; phase-outs of state deductions and exemptions are ignored; no local income tax.");
  await expect(taxes).toContainText('below the $192,300 Social Security wage base');
  await expect(taxes).toContainText("the money stays yours, so it isn't a cost");

  await openTaxes(page);
  await page.getByLabel('Household income').fill('250000');
  await expect(taxes).toContainText('at or above the $192,300 Social Security wage base, so only Medicare tax is saved');

  await page.getByRole('combobox', { name: 'State', exact: true }).selectOption('NJ');
  await expect(taxes).toContainText("New Jersey doesn't treat payroll-deducted premiums as pre-tax, so the state part of the saving is not applied to premiums.");
  await expect(taxes).toContainText('New Jersey taxes HSA contributions, so the state part of the saving is not applied to them.');

  await page.getByRole('button', { name: 'Enter tax rates myself' }).click();
  await expect(taxes).toContainText('use the rates you entered');
  await expect(taxes).toContainText('Payroll tax is whatever you entered');
  await expect(taxes).not.toContainText('wage base, so');

  await page.getByRole('button', { name: 'Leave out tax savings' }).click();
  await expect(taxes).toHaveCount(0);
  await expect(about(page).getByRole('heading', { name: 'Taxes' })).toHaveCount(0);
});

test('with every group open the section fits a 360px screen without horizontal scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await gotoApp(page);
  await openAbout(page);
  const summaries = about(page).locator('details > summary');
  const n = await summaries.count();
  expect(n).toBeGreaterThanOrEqual(6);
  for (let i = 0; i < n; i++) await summaries.nth(i).click();
  await expect(about(page).locator('details[open]')).toHaveCount(n);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const box = await about(page).boundingBox();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(360);
});
