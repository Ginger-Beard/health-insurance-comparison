import { editor, expand, expect, gotoApp, keepSamplePlans, summaryRows, test, totals } from './helpers';
import type { Page } from '@playwright/test';

// These tests also cover the detailed estimate, which is hidden unless enabled.
test.use({ detailed: true });

const NAME = 'Test Gold HMO';

async function addPlan(page: Page) {
  await page.getByRole('button', { name: 'Add a plan' }).click();
  const dlg = editor(page);
  await expect(dlg).toBeVisible();
  await dlg.getByLabel('Plan name').fill(NAME);
  await dlg.getByLabel('Plan type').selectOption('HMO');
  await dlg.getByLabel('Deductible: individual').fill('800');
  await dlg.getByLabel('Deductible: family').fill('1600');
  await dlg.getByLabel('Out-of-pocket max: individual').fill('3000');
  await dlg.getByLabel('Out-of-pocket max: family').fill('6000');
  await dlg.getByLabel('Employee + Family: premium per paycheck').fill('300');
  // Three kinds of cost share.
  await dlg.getByLabel('Primary care visit: copay amount').fill('30');
  await dlg.getByLabel('Specialist visit: type').selectOption('coinsurance');
  await dlg.getByLabel('Specialist visit: you pay (percent)').fill('20');
  await dlg.getByLabel('Hospital stay: type').selectOption('perDayCopay');
  await dlg.getByLabel('Hospital stay: copay per day').fill('250');
  await dlg.getByLabel('Hospital stay: maximum days').fill('5');
  return dlg;
}

test('add a plan by hand, then edit, duplicate and remove it', async ({ page }) => {
  await gotoApp(page);
  const dlg = await addPlan(page);
  await expect(dlg.getByText('$250 copay per day, up to 5 days', { exact: false })).toBeVisible();
  await dlg.getByRole('button', { name: 'Add plan' }).click();
  await expect(dlg).toHaveCount(0);
  // The first own plan replaced the sample plans; put them back to compare against them.
  await keepSamplePlans(page);

  // It shows up in the summary, the plan list, the cards and every chart.
  const rows = await summaryRows(page);
  expect(rows).toHaveLength(5);
  const mine = rows.find((r) => r.name === NAME)!;
  expect(mine.premiums).toBe(300 * 26);
  const listItem = page.getByRole('listitem').filter({ hasText: NAME }).first();
  await expect(listItem).toContainText('$1,600 deductible, $6,000 out-of-pocket max (Employee + Family)');
  await expect(page.getByRole('heading', { level: 3, name: NAME })).toBeVisible();
  await expect(page.getByLabel(`${NAME} premium per paycheck`)).toHaveValue('300');
  await expect(page.locator('svg text', { hasText: NAME }).first()).toBeVisible();
  await expect(page.getByRole('img', { name: new RegExp(`^${NAME}: typical`) })).toBeVisible();
  await expand(page, 'More detail: average year');
  await expect(page.getByTestId('sim-table').getByRole('row', { name: new RegExp(NAME) })).toHaveCount(1);
  await expect(page.getByRole('list').filter({ hasText: 'average year' }).getByRole('listitem').filter({ hasText: NAME })).toHaveCount(1);

  // Edit.
  await page.getByRole('button', { name: `Edit ${NAME}`, exact: true }).click();
  await expect(editor(page)).toHaveAccessibleName(`Edit ${NAME}`);
  await expect(editor(page).getByLabel('Deductible: family')).toHaveValue('1600');
  await expect(editor(page).getByLabel('Specialist visit: you pay (percent)')).toHaveValue('20');
  await editor(page).getByLabel('Deductible: family').fill('1700');
  await editor(page).getByRole('button', { name: 'Save changes' }).click();
  await expect(listItem).toContainText('$1,700 deductible');
  expect(await summaryRows(page)).toHaveLength(5);

  // Duplicate: opens a pre-filled draft that is added as a new plan.
  await page.getByRole('button', { name: `Duplicate ${NAME}`, exact: true }).click();
  await expect(editor(page).getByLabel('Plan name')).toHaveValue(`${NAME} (copy)`);
  await editor(page).getByRole('button', { name: 'Add plan' }).click();
  expect(await summaryRows(page)).toHaveLength(6);
  const t = await totals(page);
  expect(t[`${NAME} (copy)`]).toBeCloseTo(t[NAME], 2);

  // Remove asks first; dismissing keeps the plan.
  const prompts: string[] = [];
  page.once('dialog', (d) => {
    prompts.push(d.message());
    void d.dismiss();
  });
  await page.getByRole('button', { name: `Remove ${NAME} (copy)`, exact: true }).click();
  expect(prompts[0]).toContain(`${NAME} (copy)`);
  expect(await summaryRows(page)).toHaveLength(6);
  page.once('dialog', (d) => void d.accept());
  await page.getByRole('button', { name: `Remove ${NAME} (copy)`, exact: true }).click();
  await expect.poll(async () => (await summaryRows(page)).length).toBe(5);
  await expect(page.getByRole('heading', { level: 3, name: `${NAME} (copy)` })).toHaveCount(0);
});

test('validation errors show inline and nothing is saved until they are fixed', async ({ page }) => {
  await gotoApp(page);
  await page.getByRole('button', { name: 'Add a plan' }).click();
  const dlg = editor(page);
  const ded = dlg.getByLabel('Deductible: individual');
  await ded.fill('-5');
  await dlg.getByLabel('Plan name').fill('');
  await dlg.getByRole('button', { name: 'Add plan' }).click();

  await expect(dlg).toBeVisible();
  await expect(dlg.getByRole('alert').first()).toBeVisible();
  await expect(dlg.getByText(/problems? to fix before saving/)).toBeVisible();
  await expect(ded).toHaveAttribute('aria-invalid', 'true');
  await expect(dlg.getByLabel('Plan name')).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByTestId('figures-row')).toHaveCount(4);

  await ded.fill('500');
  await dlg.getByLabel('Plan name').fill('Fixed plan');
  // Out-of-pocket max must be at least the deductible; the blank plan has zeros there.
  await dlg.getByLabel('Deductible: family').fill('1000');
  await dlg.getByLabel('Out-of-pocket max: individual').fill('2000');
  await dlg.getByLabel('Out-of-pocket max: family').fill('4000');
  await dlg.getByLabel('Employee + Family: premium per paycheck').fill('100');
  await dlg.getByRole('button', { name: 'Add plan' }).click();
  await expect(dlg).toHaveCount(0);
  await keepSamplePlans(page);
  expect(await summaryRows(page)).toHaveLength(5);
});

test('Escape and Cancel discard the draft', async ({ page }) => {
  await gotoApp(page);
  const opener = page.getByRole('button', { name: 'Add a plan' });
  await opener.click();
  await editor(page).getByLabel('Plan name').fill('Never saved');
  await page.keyboard.press('Escape');
  await expect(editor(page)).toHaveCount(0);
  await expect(opener).toBeFocused();
  expect(await summaryRows(page)).toHaveLength(4);

  await page.getByRole('button', { name: 'Edit Sample Copay EPO', exact: true }).click();
  await editor(page).getByLabel('Plan name').fill('Renamed but cancelled');
  await editor(page).getByRole('button', { name: 'Cancel' }).click();
  await expect(editor(page)).toHaveCount(0);
  await expect(page.getByText('Renamed but cancelled')).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 3, name: 'Sample Copay EPO' })).toBeVisible();

  // Reopening starts from the saved plan, not the discarded draft.
  await page.getByRole('button', { name: 'Edit Sample Copay EPO', exact: true }).click();
  await expect(editor(page).getByLabel('Plan name')).toHaveValue('Sample Copay EPO');
  await page.getByRole('button', { name: 'Close without saving' }).click();
  await expect(editor(page)).toHaveCount(0);
});

test('an HSA-eligible plan asks for the employer HSA amounts and the tier 1 level can be added', async ({ page }) => {
  await gotoApp(page);
  await page.getByRole('button', { name: 'Add a plan' }).click();
  const dlg = editor(page);
  await expect(dlg.getByLabel('Employer HSA per year')).toHaveCount(0);
  await dlg.getByRole('checkbox', { name: /HSA-eligible/ }).check();
  await expect(dlg.getByLabel('Employee + Family: employer HSA per year')).toBeVisible();
  await dlg.getByRole('checkbox', { name: /preferred .Tier 1. provider group/ }).check();
  await expect(dlg.getByLabel('Tier 1 primary care visit: type')).toBeVisible();
  await dlg.getByRole('button', { name: '+ Add a note' }).click();
  await dlg.getByLabel('Note 1', { exact: true }).fill('Checked against the plan summary.');
  await dlg.getByRole('button', { name: 'Remove note 1' }).click();
  await expect(dlg.getByLabel('Note 1', { exact: true })).toHaveCount(0);
});

test('Escape closes the editor and Tab stays inside it even after clicking plain text in the dialog', async ({ page }) => {
  await gotoApp(page);
  const opener = page.getByRole('button', { name: 'Add a plan' });
  await opener.click();
  const dlg = editor(page);
  // Clicking a heading moves focus to the page body, outside every control.
  await dlg.getByRole('heading', { name: 'Basics' }).click();
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'))).toBe(true);
  await dlg.getByRole('heading', { name: 'Basics' }).click();
  await page.keyboard.press('Escape');
  await expect(dlg).toHaveCount(0);
  await expect(opener).toBeFocused();
});

test('clicking the dark backdrop closes the editor; clicking inside does not', async ({ page, isMobile }) => {
  test.skip(isMobile, 'the editor is full screen on phones, there is no backdrop');
  await gotoApp(page);
  await page.getByRole('button', { name: 'Add a plan' }).click();
  const dlg = editor(page);
  await dlg.getByRole('heading', { name: 'Basics' }).click();
  await expect(dlg).toBeVisible();
  await page.mouse.click(3, 3);
  await expect(dlg).toHaveCount(0);
});

test('the editor asks for the premium at the chosen coverage level only; the others are one click away', async ({ page }) => {
  await gotoApp(page);
  // The sample is on Employee + Family.
  await page.getByRole('button', { name: 'Add a plan' }).click();
  const dlg = editor(page);
  await expect(dlg.getByLabel('Employee + Family: premium per paycheck')).toBeVisible();
  for (const other of ['Employee Only', 'Employee + Spouse', 'Employee + Child(ren)']) await expect(dlg.getByLabel(`${other}: premium per paycheck`)).toBeHidden();
  await dlg.getByText('Other coverage levels (optional)').click();
  await dlg.getByLabel('Employee Only: premium per paycheck').fill('90');
  await expect(dlg.getByText('1 of 3 filled in.', { exact: false })).toBeVisible();
  await page.keyboard.press('Escape');

  // Switching the coverage level switches which premium is asked for first.
  await page.getByRole('button', { name: 'Employee Only', exact: true }).click();
  await page.getByRole('button', { name: 'Add a plan' }).click();
  await expect(editor(page).getByLabel('Employee Only: premium per paycheck')).toBeVisible();
  await expect(editor(page).getByLabel('Employee + Family: premium per paycheck')).toBeHidden();
});
