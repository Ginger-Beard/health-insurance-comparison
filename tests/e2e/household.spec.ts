import { expect, gotoApp, openCare, personPills, planCard, sampleWorkspace, tierButton, test } from './helpers';

// These tests also cover the detailed estimate, which is hidden unless enabled.
test.use({ detailed: true });

const plan = (id: string) => sampleWorkspace().planSet.plans.find((p: { id: string }) => p.id === id);
const fmt = (n: number) => `$${n.toLocaleString('en-US')}`;

test('coverage tier switch changes the people pills and the deductible / out-of-pocket lines', async ({ page }) => {
  await gotoApp(page);
  await openCare(page);
  const epo = plan('copay-epo');
  const epoRow = page.getByRole('listitem').filter({ has: page.getByRole('button', { name: 'Edit Sample Copay EPO', exact: true }) });

  // Sample starts on Employee + Family.
  await expect(personPills(page)).toHaveText(['Adult 1', 'Adult 2', 'Child 1', 'Child 2']);
  await expect(epoRow).toContainText(`${fmt(epo.deductibleFamily)} deductible, ${fmt(epo.oopMaxFamily)} out-of-pocket max (Employee + Family)`);

  await tierButton(page, 'Employee Only').click();
  await expect(personPills(page)).toHaveText(['Adult 1']);
  await expect(page.getByLabel('Number of Children')).toHaveCount(0);
  await expect(epoRow).toContainText(`${fmt(epo.deductibleIndividual)} deductible, ${fmt(epo.oopMaxIndividual)} out-of-pocket max (Employee Only)`);
  // The plan cards carry the same limits.
  await expect(planCard(page, 'Sample Copay EPO').getByTestId('plan-limits')).toContainText(`Deductible${fmt(epo.deductibleIndividual)}Out-of-pocket max${fmt(epo.oopMaxIndividual)}`);

  await tierButton(page, 'Employee + Spouse').click();
  await expect(personPills(page)).toHaveText(['Adult 1', 'Adult 2']);
  await expect(epoRow).toContainText(`${fmt(epo.deductibleFamily)} deductible`);
  await expect(epoRow).toContainText('(Employee + Spouse)');

  await tierButton(page, 'Employee + Child(ren)').click();
  await expect(personPills(page)).toHaveCount(1 + 1 + (await page.getByLabel('Number of Children').inputValue() === '1' ? 0 : 1));
  await expect(page.getByLabel('Number of Children')).toBeVisible();
});

test('the children count adds and removes people', async ({ page }) => {
  await gotoApp(page);
  await openCare(page);
  const kids = page.getByLabel('Number of Children');
  await expect(kids).toHaveValue('2');
  await expect(personPills(page)).toHaveCount(4);

  await kids.fill('4');
  await expect(personPills(page)).toHaveText(['Adult 1', 'Adult 2', 'Child 1', 'Child 2', 'Child 3', 'Child 4']);
  await kids.fill('1');
  await expect(personPills(page)).toHaveText(['Adult 1', 'Adult 2', 'Child 1']);

  // Never fewer than one child while the tier covers children, never more than the maximum.
  await kids.fill('0');
  await expect(personPills(page)).toHaveCount(3);
  await kids.fill('99');
  await expect(personPills(page)).toHaveCount(2 + 8);
});
