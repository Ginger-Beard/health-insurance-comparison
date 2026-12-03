import { expect, gotoApp, openOptions, sampleWorkspace, seedStorage, test, totals } from './helpers';

// These tests also cover the detailed estimate, which is hidden unless enabled.
test.use({ detailed: true });

type Share = { kind: string; amount?: number };
type Plan = { id: string; name: string; services: Record<string, Share>; mailOrder: Record<string, Share>; tier1?: Record<string, Share> };
const plan = (id: string): Plan => sampleWorkspace().planSet.plans.find((p: Plan) => p.id === id);
const people = () => sampleWorkspace().household.people as { usage: Record<string, number> }[];
const sum = (key: string) => people().reduce((s, p) => s + (p.usage[key] || 0), 0);

test('Tier 1 toggle lowers office-visit copays only on plans that have a Tier 1 level', async ({ page }) => {
  await gotoApp(page);
  const before = await totals(page);
  await openOptions(page);
  await page.getByRole('checkbox', { name: 'Our doctors are Tier 1 providers' }).check();

  const ppo = plan('choice-ppo');
  const expected = sum('pcpVisits') * (ppo.services.pcp.amount! - ppo.tier1!.pcp.amount!) + sum('specialistVisits') * (ppo.services.specialist.amount! - ppo.tier1!.specialist.amount!);
  expect(expected).toBeGreaterThan(0);
  await expect.poll(async () => before['Sample Choice PPO'] - (await totals(page))['Sample Choice PPO']).toBeCloseTo(expected, 2);
  const after = await totals(page);
  expect(after['Sample Copay EPO']).toBeCloseTo(before['Sample Copay EPO'], 2);
  expect(after['Sample HSA Saver']).toBeCloseTo(before['Sample HSA Saver'], 2);

  await page.getByRole('checkbox', { name: 'Our doctors are Tier 1 providers' }).uncheck();
  await expect.poll(async () => (await totals(page))['Sample Choice PPO']).toBeCloseTo(before['Sample Choice PPO'], 2);
});

test('mail order replaces 12 retail fills with 4 mail-order fills', async ({ page }) => {
  // A copay is capped at the drug's price, so pin the generic price above every copay (the survey's
  // typical generic fill can be cheaper than a copay, which would hide the mail-order saving).
  const ws = sampleWorkspace();
  ws.priceBasis.overrides = { rxGeneric: 50 };
  await seedStorage(page, ws);
  await gotoApp(page);
  const before = await totals(page);
  await openOptions(page);
  await page.getByRole('checkbox', { name: 'Use 90-day mail order for prescriptions' }).check();

  const generics = sum('genericRxPerMonth');
  expect(generics).toBeGreaterThan(0);
  for (const [id, name] of [['copay-epo', 'Sample Copay EPO'], ['choice-ppo', 'Sample Choice PPO']] as const) {
    const p = plan(id);
    expect(p.services.rxGeneric.kind).toBe('copay');
    const expected = generics * (12 * p.services.rxGeneric.amount! - 4 * p.mailOrder.rxGeneric.amount!);
    await expect.poll(async () => before[name] - (await totals(page))[name]).toBeCloseTo(expected, 2);
  }
  await page.getByRole('checkbox', { name: 'Use 90-day mail order for prescriptions' }).uncheck();
  await expect.poll(async () => (await totals(page))['Sample Copay EPO']).toBeCloseTo(before['Sample Copay EPO'], 2);
});

test('a negative premium typed under Plan Costs is rejected with a message, never stored', async ({ page }) => {
  await gotoApp(page);
  const before = await totals(page);
  await page.getByLabel('Sample Copay EPO premium per paycheck').fill('-100');
  await expect(page.getByTestId('premium-negative')).toContainText('A premium can\'t be negative');
  expect((await totals(page))['Sample Copay EPO']).toBe(before['Sample Copay EPO']);
  await page.getByLabel('Sample Copay EPO premium per paycheck').fill('100');
  await expect(page.getByTestId('premium-negative')).toHaveCount(0);
  await expect.poll(async () => (await totals(page))['Sample Copay EPO']).toBeLessThan(before['Sample Copay EPO']);
});
