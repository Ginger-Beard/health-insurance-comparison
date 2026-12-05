import * as fs from 'node:fs';
import * as path from 'node:path';
import { editor, expect, figureRows, gotoApp, openAbout, tierButton, test } from './helpers';
import { parseSbcPlainText } from '../../lib/sbc/layout';
import { renderSbcPdf } from '../sbc/pdf-fixture';

// Expecting a baby, the import review's deductible / example check, and the preventive-medicine box.

const HSA_FIXTURE = path.join(__dirname, '../sbc/fixtures/bluepeak-hsa-3200.txt');
const PPO_FIXTURE = path.join(__dirname, '../sbc/fixtures/northwind-gold-ppo.txt');
let hsaPdf: Buffer;
let ppoPdf: Buffer;
test.beforeAll(() => {
  hsaPdf = Buffer.from(renderSbcPdf(parseSbcPlainText(fs.readFileSync(HSA_FIXTURE, 'utf8'))).bytes);
  ppoPdf = Buffer.from(renderSbcPdf(parseSbcPlainText(fs.readFileSync(PPO_FIXTURE, 'utf8'))).bytes);
});

test('expecting a baby: one checkbox on an adult row, the tier nudge, the switch, and the results say so', async ({ page }) => {
  await gotoApp(page);
  // The sample covers a family of four; go to Employee Only first.
  await tierButton(page, 'Employee Only').click();
  const box = page.getByTestId('expecting-adult-1');
  await expect(box).toBeVisible();
  await expect(page.getByRole('checkbox', { name: 'Expecting a baby this plan year' })).toHaveCount(1);
  const before = await figureRows(page);
  await box.check();
  // The tier does not cover children: one line with a one-click switch, and the baby is left out until then.
  const nudge = page.getByTestId('baby-tier-nudge');
  await expect(nudge).toContainText('Adding the baby usually moves you to Employee + Child(ren).');
  await expect(nudge).toContainText('Until you switch, the estimate leaves the baby out.');
  await expect(page.getByTestId('verdict-baby')).toContainText('Includes the birth but not the baby');
  // The birth alone raises every plan's typical year.
  await expect
    .poll(async () => {
      const now = await figureRows(page);
      return now.every((r) => r.typical > (before.find((b) => b.name === r.name)?.typical ?? Infinity));
    })
    .toBe(true);
  await nudge.getByRole('button', { name: 'Switch' }).click();
  await expect(tierButton(page, 'Employee + Child(ren)')).toHaveAttribute('aria-pressed', 'true');
  await expect(nudge).toHaveCount(0);
  // No child is invented: the sample's two children, set aside when Employee Only was chosen, come
  // back (the tier switch restores the people it removed), and nobody else is added.
  await expect(page.getByTestId('person-ages').getByTestId(/^person-age-/)).toHaveCount(3);
  await expect(page.getByTestId('baby-included')).toBeVisible();
  await expect(page.getByTestId('verdict-baby')).toContainText('Includes the expected baby');
  // The itemised example year has a "Childbirth and newborn care" group.
  await page.getByRole('button', { name: /^Line by line: two example households on this plan/ }).first().click();
  await expect(page.getByTestId('plan-breakdown-typical').first()).toContainText('Childbirth and newborn care');
  // About this estimate names the three labelled defaults.
  await openAbout(page);
  const about = page.getByTestId('about-population');
  await expect(about).toContainText('is marked as expecting a baby');
  await expect(about).toContainText('this calculator’s own defaults, not survey figures: 15% of the birth stay’s bill is billed for the baby, a 10% chance the baby has a hospital stay of their own, and 2 sick visits in the first year');
  // Unticking with children listed adds and removes nobody.
  await box.uncheck();
  await expect(page.getByTestId('person-ages').getByTestId(/^person-age-/)).toHaveCount(3);
  await expect(page.getByTestId('verdict-baby')).toHaveCount(0);
});

test('the import review shows the deductible and out-of-pocket maximum read, and checks the insurer’s examples', async ({ page }) => {
  await gotoApp(page);
  await page.getByTestId('sbc-file-input').setInputFiles({ name: 'hsa.pdf', mimeType: 'application/pdf', buffer: hsaPdf });
  const dlg = editor(page);
  await expect(dlg).toBeVisible({ timeout: 20_000 });
  await expect(dlg.getByTestId('import-deductible')).toHaveText('$3,200 individual / $6,400 family');
  await expect(dlg.getByTestId('import-oop')).toHaveText('$6,000 individual / $12,000 family');
  // Bluepeak's three examples come out close (its fracture example is all below the deductible: $2,800 exactly).
  await expect(dlg.getByTestId('import-example-check')).toHaveText(/^Checked against the insurer’s own three examples: within \$\d+ on all three\.$/);
  // The preventive-medicine box is set from "preventive prescription drugs" before the deductible.
  await dlg.getByRole('button', { name: 'Show every field' }).click();
  await expect(dlg.getByTestId('pe-preventive-rx')).toBeChecked();
  await dlg.getByRole('button', { name: 'Skip' }).or(dlg.getByRole('button', { name: 'Cancel' })).first().click();

  // Northwind's invented diabetes example (drug tiers and fills are not printed) is far from what the
  // calculator gets: flagged, rows marked. Its baby example, priced on its own pregnancy rows, is close.
  await page.getByTestId('sbc-file-input').setInputFiles({ name: 'ppo.pdf', mimeType: 'application/pdf', buffer: ppoPdf });
  await expect(dlg).toBeVisible({ timeout: 20_000 });
  await expect(dlg.getByTestId('import-deductible')).toHaveText('$1,500 individual / $3,000 family');
  await expect(dlg.getByTestId('import-oop')).toHaveText('$6,500 individual / $13,000 family');
  await expect(dlg.getByTestId('import-example-check')).toContainText(/The insurer’s example for managing diabetes comes out \$[\d,]+ different from this calculator/);
  await expect(dlg.getByTestId('import-example-check')).toContainText('check the rows marked below');
  await expect(dlg.getByText(/Used in the insurer’s example for managing diabetes/).first()).toBeVisible();
  // Not set for a PPO whose drugs are all covered before the deductible.
  await dlg.getByRole('button', { name: 'Show every field' }).click();
  await expect(dlg.getByTestId('pe-preventive-rx')).not.toBeChecked();
});

test('the preventive-medicine checkbox in the plan editor is saved with the plan', async ({ page }) => {
  await gotoApp(page);
  await page.getByRole('button', { name: 'Edit Sample HSA Saver', exact: true }).click();
  const dlg = editor(page);
  await expect(dlg).toBeVisible();
  const box = dlg.getByRole('checkbox', { name: /Pays listed preventive medicines before the deductible/ });
  await expect(box).not.toBeChecked();
  await box.check();
  await dlg.getByRole('button', { name: /^Save/ }).click();
  await expect(dlg).toHaveCount(0);
  await page.getByRole('button', { name: 'Edit Sample HSA Saver', exact: true }).click();
  await expect(editor(page).getByRole('checkbox', { name: /Pays listed preventive medicines before the deductible/ })).toBeChecked();
});
