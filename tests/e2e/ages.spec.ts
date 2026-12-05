// Per-person ages in step 2 and what they do to the population estimate. Uses only the bundled
// fictional sample (and copies of it with ages removed, standing in for an older workspace).

import type { Page } from '@playwright/test';
import { expect, fillNumber, gotoApp, openAbout, sampleWorkspace, savedWorkspace, seedStorage, simRows, test } from './helpers';

const means = async (page: Page) => Object.fromEntries((await simRows(page)).map((r) => [r.name, r.mean]));
const age = (page: Page, name: string) => page.getByLabel(`Age of ${name}`);

/** The sample as a version-3 workspace: no ages, no slots. */
function oldSample() {
  const ws = sampleWorkspace();
  ws.schemaVersion = 3;
  ws.household.schemaVersion = 3;
  for (const p of ws.household.people) {
    delete p.age;
    delete p.coveredAs;
  }
  return ws;
}

test('every covered person has an age field, adults included, and edits are saved', async ({ page }) => {
  await gotoApp(page);
  const ages = page.getByTestId('person-ages');
  await expect(ages.getByRole('spinbutton')).toHaveCount(4);
  await expect(ages.getByText('Age', { exact: true })).toHaveCount(4);
  await fillNumber(age(page, 'Adult 1'), 52);
  await fillNumber(age(page, 'Adult 2'), 47);
  await fillNumber(age(page, 'Child 1'), 15);
  await fillNumber(age(page, 'Child 2'), 4);
  const ws = await savedWorkspace(page, (w) => w.household.people.map((p: { age: number }) => p.age).join() === '52,47,15,4');
  expect(ws.household.people.map((p: { ageBand: string }) => p.ageBand)).toEqual(['adult', 'adult', 'child', 'child']);
  await expect(page.locator('#step-coverage')).toContainText('ages 52, 47, 15, 4');
});

test('changing an adult’s age from 25 to 60 raises simulated costs on every plan', async ({ page }) => {
  await gotoApp(page);
  const start = await means(page);
  await fillNumber(age(page, 'Adult 1'), 25);
  await savedWorkspace(page, (w) => w.household.people[0].age === 25);
  // The sample's 41 is in the 30 to 44 group; wait until the results move to the 18 to 29 group.
  await expect.poll(async () => JSON.stringify(await means(page))).not.toBe(JSON.stringify(start));
  const young = await means(page);
  await fillNumber(age(page, 'Adult 1'), 60);
  await savedWorkspace(page, (w) => w.household.people[0].age === 60);
  for (const plan of Object.keys(young)) await expect.poll(async () => (await means(page))[plan]).toBeGreaterThan(young[plan]);
});

test('a covered child aged 19 is accepted and drawn from the 18 to 29 group; a child over 25 is pulled back', async ({ page }) => {
  await gotoApp(page);
  await fillNumber(age(page, 'Child 1'), 19);
  const ws = await savedWorkspace(page, (w) => w.household.people[2].age === 19);
  expect(ws.household.people[2]).toMatchObject({ coveredAs: 'child', ageBand: 'adult' });
  expect(ws.household.tier).toBe('family');
  await expect(page.locator('#step-coverage')).toContainText('2 children');
  await expect(page.getByText('A child can stay on a parent’s plan until 26')).toBeVisible();
  await openAbout(page);
  await expect(page.getByTestId('about-population')).toContainText('Child 1 (19): 18 to 29');
  // 30 is outside a covered child's range: kept to 25 when the field is left.
  await age(page, 'Child 1').fill('30');
  await age(page, 'Child 1').blur();
  await expect(age(page, 'Child 1')).toHaveValue('25');
  await savedWorkspace(page, (w) => w.household.people[2].age === 25);
});

test('65 and over shows a plain note and uses the 55 to 64 group', async ({ page }) => {
  await gotoApp(page);
  await expect(page.getByTestId('age-65-note')).toHaveCount(0);
  await fillNumber(age(page, 'Adult 2'), 67);
  const note = page.getByTestId('age-65-note');
  await expect(note).toContainText('The estimate covers people under 65 with employer coverage');
  await expect(note).toContainText('Adult 2');
  await expect(note).toContainText('55 to 64 group');
  await openAbout(page);
  await expect(page.getByTestId('about-population')).toContainText('Adult 2 (67): 55 to 64');
  await fillNumber(age(page, 'Adult 2'), 64);
  await expect(note).toHaveCount(0);
});

test('an older workspace loads with typical ages and asks once for real ones', async ({ page }) => {
  await seedStorage(page, oldSample());
  await gotoApp(page);
  for (const [name, a] of [['Adult 1', '40'], ['Adult 2', '40'], ['Child 1', '9'], ['Child 2', '0']]) await expect(age(page, name)).toHaveValue(a);
  const prompt = page.getByTestId('ages-assumed');
  await expect(prompt).toContainText('Add ages for a closer estimate');
  // Editing one age keeps the prompt until the others are dealt with; "Keep these ages" ends it.
  await fillNumber(age(page, 'Adult 1'), 44);
  await savedWorkspace(page, (w) => w.household.people[0].age === 44 && !w.household.people[0].ageAssumed && w.household.people[1].ageAssumed === true);
  await expect(prompt).toBeVisible();
  await prompt.getByRole('button', { name: 'Keep these ages' }).click();
  await expect(prompt).toHaveCount(0);
  await savedWorkspace(page, (w) => w.schemaVersion === 10 && w.household.people.every((p: { ageAssumed?: boolean }) => !p.ageAssumed));
  await page.reload();
  await expect(age(page, 'Adult 2')).toHaveValue('40');
  await expect(page.getByTestId('ages-assumed')).toHaveCount(0);
});

test.describe('phone', () => {
  test.skip(({ isMobile }) => !isMobile, 'phone project only');
  test('ages, the 65+ note and the old-workspace prompt fit without horizontal scroll', async ({ page }) => {
    await seedStorage(page, oldSample());
    for (const width of [360, 412]) {
      await page.setViewportSize({ width, height: 800 });
      await gotoApp(page);
      await fillNumber(age(page, 'Adult 1'), 70);
      await expect(page.getByTestId('age-65-note')).toBeVisible();
      await expect(page.getByTestId('ages-assumed')).toBeVisible();
      const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      expect(over).toBeLessThanOrEqual(0);
      const box = await page.getByTestId('person-ages').boundingBox();
      expect(box && box.x + box.width).toBeLessThanOrEqual(width);
      for (const name of ['Adult 1', 'Adult 2', 'Child 1', 'Child 2']) {
        const b = await age(page, name).boundingBox();
        expect(b && b.x >= 0 && b.x + b.width <= width, `${name}'s age field fits at ${width}px`).toBe(true);
      }
    }
  });
});
