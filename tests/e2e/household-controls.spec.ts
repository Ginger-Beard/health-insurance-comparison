// Step 2 household controls: "expecting a baby" moves between adults in one step, the child count
// can reach 0 while someone is expecting, and a tier switch away and back brings the same people
// back. Uses only the bundled fictional sample (family: Adult 1, Adult 2, Child 1, Child 2).

import type { Page } from '@playwright/test';
import { expect, fillNumber, gotoApp, savedWorkspace, tierButton, test } from './helpers';

const people = (page: Page) => page.getByTestId('person-ages').getByTestId(/^person-age-/);
const age = (page: Page, name: string) => page.getByLabel(`Age of ${name}`);
const fewer = (page: Page) => page.getByRole('button', { name: 'One fewer child' });
const ids = (ws: { household: { people: { id: string }[] } }) => ws.household.people.map((p) => p.id).join();

test('moving "expecting a baby" to the other adult adds no child, and 0 children is reachable while expecting', async ({ page }) => {
  await gotoApp(page);
  await expect(people(page)).toHaveCount(4);
  // Nobody expecting: the count stops at 1.
  await fewer(page).click();
  await expect(people(page)).toHaveCount(3);
  await expect(fewer(page)).toBeDisabled();
  // Adult 1 expecting: the count can go to 0 (the baby is not counted).
  await page.getByTestId('expecting-adult-1').check();
  await expect(fewer(page)).toBeEnabled();
  await fewer(page).click();
  await expect(people(page)).toHaveCount(2);
  await expect(page.locator('#children-count')).toHaveValue('0');
  await expect(page.getByTestId('children-without-baby')).toContainText('Not counting the baby');
  await savedWorkspace(page, (w) => ids(w) === 'adult-1,adult-2' && w.household.people[0].expectingBaby === true);
  // Move the flag to Adult 2: still two people, no phantom child.
  await page.getByTestId('expecting-adult-2').check();
  await expect(page.getByTestId('expecting-adult-1')).not.toBeChecked();
  await expect(page.getByTestId('expecting-adult-2')).toBeChecked();
  await expect(people(page)).toHaveCount(2);
  const ws = await savedWorkspace(page, (w) => w.household.people[1]?.expectingBaby === true);
  expect(ids(ws)).toBe('adult-1,adult-2');
  expect(ws.household.people[0].expectingBaby).toBeUndefined();
  await expect(page.getByTestId('baby-included')).toBeVisible();
  // Unticking with no child listed brings one child back (the tier covers children), with the age it had.
  await page.getByTestId('expecting-adult-2').uncheck();
  await expect(people(page)).toHaveCount(3);
  await expect(page.locator('#children-count')).toHaveValue('1');
  await expect(age(page, 'Child 1')).toHaveValue('8');
});

test('switching tier away and back restores the same people with their ages', async ({ page }) => {
  await gotoApp(page);
  await fillNumber(age(page, 'Adult 2'), 33);
  await fillNumber(age(page, 'Child 1'), 12);
  await fillNumber(age(page, 'Child 2'), 5);
  await savedWorkspace(page, (w) => w.household.people.map((p: { age: number }) => p.age).join() === '41,33,12,5');

  await tierButton(page, 'Employee Only').click();
  await expect(people(page)).toHaveCount(1);
  // The people set aside are not saved with the workspace.
  const solo = await savedWorkspace(page, (w) => w.household.tier === 'employee');
  expect(ids(solo)).toBe('adult-1');
  expect(JSON.stringify(solo)).not.toMatch(/stash/i);

  await tierButton(page, 'Employee + Family').click();
  await expect(people(page)).toHaveCount(4);
  await expect(age(page, 'Adult 2')).toHaveValue('33');
  await expect(age(page, 'Child 1')).toHaveValue('12');
  await expect(age(page, 'Child 2')).toHaveValue('5');
  await expect(page.locator('#step-coverage')).toContainText('ages 41, 33, 12, 5');
  const back = await savedWorkspace(page, (w) => w.household.tier === 'family' && w.household.people.length === 4);
  expect(ids(back)).toBe('adult-1,adult-2,child-1,child-2');
  expect(back.household.people.map((p: { age: number }) => p.age)).toEqual([41, 33, 12, 5]);

  // Via the spouse tier: the spouse comes back first, then both children.
  await tierButton(page, 'Employee Only').click();
  await tierButton(page, 'Employee + Spouse').click();
  await expect(people(page)).toHaveCount(2);
  await expect(age(page, 'Adult 2')).toHaveValue('33');
  await tierButton(page, 'Employee + Family').click();
  await expect(people(page)).toHaveCount(4);
  await expect(age(page, 'Child 2')).toHaveValue('5');
});
