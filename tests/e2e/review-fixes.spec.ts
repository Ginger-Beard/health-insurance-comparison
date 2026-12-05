import * as fs from 'node:fs';
import * as path from 'node:path';
import { editor, expect, gotoApp, planCard, sampleWorkspace, seedStorage, test } from './helpers';
import { parseSbcPlainText } from '../../lib/sbc/layout';
import { renderSbcPdf } from '../sbc/pdf-fixture';

// Schema 9: a deductible or out-of-pocket maximum that was not entered blocks the comparison (it is
// never priced as $0), and care a plan does not cover has its own line, outside the caps.

test('a maximum that was not entered blocks the comparison with a prompt, and entering it brings the comparison back', async ({ page }) => {
  const ws = sampleWorkspace();
  const epo = ws.planSet.plans[0];
  expect(epo.name).toBe('Sample Copay EPO');
  epo.oopMaxFamily = 0;
  epo.limitsEntered = { ...epo.limitsEntered, oopMaxFamily: false };
  await seedStorage(page, ws);
  await gotoApp(page);

  const verdict = page.getByTestId('verdict');
  await expect(verdict).toHaveAttribute('data-status', 'incomplete');
  await expect(page.getByTestId('verdict-headline')).toHaveText("Enter Sample Copay EPO's out-of-pocket maximum to see a comparison.");
  await expect(page.getByTestId('go-to-premiums')).toHaveText('Enter the missing figures');
  // No yearly cost anywhere while it is missing; the card says what is missing.
  const card = planCard(page, 'Sample Copay EPO');
  await expect(card.getByTestId('plan-oop-max')).toHaveText('Not entered');
  await expect(card.getByTestId('plan-sim-missing')).toHaveText('Enter this plan’s out-of-pocket maximum in step 3 to see its yearly cost.');
  await expect(page.getByTestId('plan-sim')).toHaveCount(0);
  await expect(page.getByTestId('odds-missing')).toBeVisible();

  // Step 3 has a field for it; the value is saved when the field is left.
  const field = page.getByLabel('Sample Copay EPO out-of-pocket maximum (family)');
  await field.fill('7500');
  await field.press('Enter');
  await expect(verdict).toHaveAttribute('data-status', 'ok');
  await expect(card.getByTestId('plan-oop-max')).toHaveText('$7,500');
  await expect(page.getByTestId('missing-limits')).toHaveCount(0);
});

test('an SBC whose out-of-pocket limit cannot be read: the import says so and asks for it', async ({ page }) => {
  const text = fs.readFileSync(path.join(__dirname, '../sbc/fixtures/northwind-gold-ppo.txt'), 'utf8').replace(/^What is the out-of-pocket limit for this plan\?.*\n/m, '');
  const pdf = Buffer.from(renderSbcPdf(parseSbcPlainText(text)).bytes);
  await gotoApp(page);
  await page.getByTestId('sbc-file-input').setInputFiles({ name: 'no-limit.pdf', mimeType: 'application/pdf', buffer: pdf });
  const dlg = editor(page);
  await expect(dlg).toBeVisible({ timeout: 20_000 });
  await expect(dlg.getByTestId('import-oop')).toHaveText('not read individual / not read family');
  await expect(dlg.getByTestId('import-example-check')).toContainText('were not checked');
  // The two limits are flagged and empty ("not entered"), never $0.
  const ind = dlg.getByLabel('Out-of-pocket max: individual');
  await expect(ind).toHaveValue('');
  await ind.fill('6500');
  await dlg.getByLabel('Out-of-pocket max: family').fill('13000');
  await dlg.getByLabel('Employee + Family: premium per paycheck').fill('0');
  await dlg.getByRole('button', { name: 'Add plan' }).click();
  await expect(dlg).toHaveCount(0);
  // A $0 premium typed in the editor counts as entered: the plan is compared.
  await expect(page.getByTestId('verdict')).toHaveAttribute('data-status', 'ok');
});

test.describe('care the plan does not cover', () => {
  test.use({ detailed: true });

  test('has its own line in the plan card, counted in full on top of the out-of-pocket figure', async ({ page }) => {
    const ws = sampleWorkspace();
    ws.estimateMode = 'detailed';
    ws.planSet.plans[0].services.chiroAcupuncture = { kind: 'notCovered' };
    ws.household.people[0].usage.chiroAcupunctureVisits = 4;
    await seedStorage(page, ws);
    await gotoApp(page);
    const card = planCard(page, 'Sample Copay EPO');
    await card.getByRole('button', { name: /Care you told us to expect/ }).click();
    const line = card.getByTestId('not-covered-line');
    await expect(line).toContainText('Not covered by this plan: you pay the full price');
    await expect(line).toContainText('Counts toward neither the deductible nor the out-of-pocket maximum.');
    await line.getByRole('button').first().click();
    await expect(line).toContainText('Adult 1: Chiropractic / acupuncture visits × 4');
    // Other plans cover it as usual: no such line.
    await planCard(page, 'Sample Choice PPO').getByRole('button', { name: /Care you told us to expect/ }).click();
    await expect(planCard(page, 'Sample Choice PPO').getByTestId('not-covered-line')).toHaveCount(0);
  });
});
