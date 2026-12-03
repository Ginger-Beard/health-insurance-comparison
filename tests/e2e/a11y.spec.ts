import type { Page } from '@playwright/test';
import { editor, expand, expect, gotoApp, openAbout, openAdvanced, openCare, openExactCare, openExpectedCare, openNetworkPrices, openOdds, openOptions, openPrices, test, useDetailed, openSavedData } from './helpers';

// These tests also cover the detailed estimate, which is hidden unless enabled.
test.use({ detailed: true });

const FORM_ROLE = /^\s*- (textbox|spinbutton|combobox|checkbox|radio|slider|searchbox|switch)(?= |:|$)/;

/** Form controls the accessibility tree lists without a name (`- spinbutton: "2"` instead of `- spinbutton "name"`). */
async function unnamed(page: Page, root = page.locator('body')): Promise<string[]> {
  const snapshot = await root.ariaSnapshot();
  return snapshot.split('\n').filter((l) => FORM_ROLE.test(l) && !/^\s*- \w+ "/.test(l));
}

test('every input on the page has an accessible name', async ({ page }) => {
  await gotoApp(page);
  expect(await unnamed(page)).toEqual([]);

  // Expanded sections too.
  await openExpectedCare(page);
  await openPrices(page);
  await openOdds(page);
  await openCare(page);
  await openExactCare(page);
  await page.getByRole('checkbox', { name: 'Might start a specialty drug' }).check();
  await page.getByRole('checkbox', { name: 'Planned hospital stay' }).check();
  expect(await unnamed(page)).toEqual([]);

  await page.getByRole('button', { name: 'Enter tax rates myself' }).click();
  expect(await unnamed(page)).toEqual([]);
  await page.getByRole('button', { name: 'Employee Only' }).click();
  expect(await unnamed(page)).toEqual([]);
});

test('the plan editor is a labelled modal dialog whose fields are all named and distinct', async ({ page }) => {
  await gotoApp(page);
  await page.getByRole('button', { name: 'Add a plan' }).click();
  const dlg = editor(page);
  await expect(dlg).toHaveAccessibleName('Add a plan');
  await expect(dlg).toHaveAttribute('aria-modal', 'true');
  expect(await unnamed(page, dlg)).toEqual([]);

  // Turn everything optional on, then check names again and that no two fields share one.
  await dlg.getByRole('checkbox', { name: /HSA-eligible/ }).check();
  await dlg.getByRole('checkbox', { name: /Tier 1/ }).check();
  await dlg.getByRole('button', { name: '+ Add a note' }).click();
  await dlg.locator('details > summary').first().click();
  expect(await unnamed(page, dlg)).toEqual([]);
  const names = (await dlg.ariaSnapshot()).split('\n').filter((l) => FORM_ROLE.test(l) && /^\s*- (spinbutton|textbox|combobox) "/.test(l)).map((l) => /"(.*)"/.exec(l)![1]);
  const dupes = names.filter((n, i) => names.indexOf(n) !== i);
  expect(Array.from(new Set(dupes))).toEqual([]);
});

test('the editor traps focus and Tab reaches the save button', async ({ page }) => {
  await gotoApp(page);
  const opener = page.getByRole('button', { name: 'Add a plan' });
  await opener.click();
  const dlg = editor(page);
  const inDialog = () => page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'));

  // Focus starts inside the dialog.
  expect(await inDialog()).toBe(true);

  // Focus starts on the plan name; Shift+Tab goes to the close button (first in the dialog),
  // and once more it wraps to the last control, which is the save button.
  await page.keyboard.press('Shift+Tab');
  await expect(dlg.getByRole('button', { name: 'Close without saving' })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  expect(await inDialog()).toBe(true);
  await expect(dlg.getByRole('button', { name: 'Add plan' })).toBeFocused();
  // And Tab from the last wraps back to the first.
  await page.keyboard.press('Tab');
  await expect(dlg.getByRole('button', { name: 'Close without saving' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dlg.getByLabel('Plan name')).toBeFocused();

  // Tabbing forward from the start reaches the save button, never leaving the dialog.
  let reached = false;
  for (let i = 0; i < 900 && !reached; i++) {
    await page.keyboard.press('Tab');
    if (!(await inDialog())) throw new Error(`focus left the dialog after ${i + 1} Tab presses`);
    reached = await page.evaluate(() => document.activeElement?.textContent?.trim() === 'Add plan');
  }
  expect(reached, 'Tab never reached the save button').toBe(true);

  // Closing returns focus to the button that opened the editor.
  await page.keyboard.press('Escape');
  await expect(dlg).toHaveCount(0);
  await expect(opener).toBeFocused();
});

test('the page behind the editor does not scroll while it is open', async ({ page }) => {
  await gotoApp(page);
  await page.getByRole('button', { name: 'Add a plan' }).click();
  await expect.poll(() => page.evaluate(() => document.body.style.overflow)).toBe('hidden');
  await page.keyboard.press('Escape');
  await expect.poll(() => page.evaluate(() => document.body.style.overflow)).not.toBe('hidden');
});

test('toggle controls expose their state', async ({ page }) => {
  await gotoApp(page);
  await openAdvanced(page);
  await expect(page.getByRole('button', { name: 'What might happen (see and edit the odds)' })).toHaveAttribute('aria-expanded', 'false');
  await page.getByRole('button', { name: 'What might happen (see and edit the odds)' }).click();
  await expect(page.getByRole('button', { name: 'What might happen (see and edit the odds)' })).toHaveAttribute('aria-expanded', 'true');
  await openExpectedCare(page);
  await expect(page.getByRole('radio', { name: 'About the same' }).first()).toBeChecked();
  await expect(page.getByTestId('estimate-mode').getByRole('radio', { name: 'Survey years (simpler)' })).toBeChecked();
  await expect(page.getByRole('button', { name: 'Employee + Family' })).toHaveAttribute('aria-pressed', 'true');
});

test('with every section open there are no duplicate ids, every control is named and help buttons are reachable by keyboard', async ({ page }) => {
  await gotoApp(page);
  // Population estimate first, then the detailed one, each with every section open.
  for (const open of [openExpectedCare, openOptions, openNetworkPrices, openAbout]) await open(page);
  await expand(page, 'More detail: how often');
  await expand(page, 'More detail: average year');
  await expand(page, 'All simulated figures');
  await page.getByRole('button', { name: /^Line by line: two example households/ }).first().click();
  await useDetailed(page);
  for (const open of [openCare, openExactCare, openPrices, openOdds]) await open(page);
  await expand(page, 'Care you told us to expect');
  await expand(page, 'All simulated figures');
  const dupes = await page.evaluate(() => {
    const ids = Array.from(document.querySelectorAll('[id]')).map((e) => e.id);
    return Array.from(new Set(ids.filter((id, i) => ids.indexOf(id) !== i)));
  });
  expect(dupes).toEqual([]);
  expect(await unnamed(page)).toEqual([]);
  // Every collapsible toggle exposes its state.
  const toggles = page.locator('button[aria-expanded]');
  expect(await toggles.count()).toBeGreaterThan(10);
  // Help buttons are real buttons with a name, in the tab order.
  const help = page.getByTestId('help-button');
  expect(await help.count()).toBeGreaterThan(5);
  for (const b of await help.all()) {
    await expect(b).toHaveAccessibleName(/^About /);
    expect(await b.getAttribute('tabindex')).not.toBe('-1');
  }
  // Visible focus: a focused control gets an outline.
  await openSavedData(page);
  await page.getByRole('button', { name: 'Save to file' }).focus();
  await page.keyboard.press('Tab');
  const outline = await page.evaluate(() => getComputedStyle(document.activeElement as Element).outlineStyle);
  expect(outline).not.toBe('none');
});
