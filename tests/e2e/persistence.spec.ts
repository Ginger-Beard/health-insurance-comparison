import * as fs from 'node:fs';
import * as path from 'node:path';
import { alerts, banner, expect, gotoApp, routePreset, SAMPLE_BANNER, sampleWorkspace, savedWorkspace, seedStorage, simRows, summaryRows, test, openSavedData } from './helpers';
import { validateWorkspace } from '../../lib/validate';

// These tests also cover the detailed estimate, which is hidden unless enabled.
test.use({ detailed: true });

const setName = (page: import('@playwright/test').Page, name: string) => page.getByLabel('Plan set name').fill(name);

test('changes survive a reload (localStorage)', async ({ page }) => {
  await gotoApp(page);
  await setName(page, 'My persistence test');
  await page.getByRole('button', { name: 'Employee + Spouse' }).click();
  await savedWorkspace(page, (ws) => ws.planSet.name === 'My persistence test' && ws.household.tier === 'employeeSpouse');

  await page.reload();
  await expect(banner(page)).toHaveText('Restored from this browser.');
  await expect(page.getByLabel('Plan set name')).toHaveValue('My persistence test');
  await expect(page.getByRole('button', { name: 'Employee + Spouse' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('My persistence test: Copay EPO vs')).toBeVisible();
});

test('export downloads valid JSON that imports in a fresh browser context', async ({ page, browser }, testInfo) => {
  await gotoApp(page);
  await setName(page, 'Exported set');
  await page.getByRole('button', { name: 'Employee Only' }).click();
  const download = page.waitForEvent('download');
  await openSavedData(page);
  await page.getByRole('button', { name: 'Save to file' }).click();
  const dl = await download;
  expect(dl.suggestedFilename()).toBe('exported-set-workspace.json');
  const file = testInfo.outputPath('export.json');
  await dl.saveAs(file);
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const checked = validateWorkspace(data);
  expect(checked.ok, checked.ok ? '' : checked.problems.join('\n')).toBe(true);
  expect(data.planSet.name).toBe('Exported set');
  expect(data.household.tier).toBe('employee');

  const ctx = await browser.newContext(testInfo.project.use);
  const fresh = await ctx.newPage();
  const seen: string[] = [];
  fresh.on('pageerror', (e) => seen.push(e.message));
  await gotoApp(fresh);
  await expect(banner(fresh)).toHaveText(SAMPLE_BANNER);
  const chooser = fresh.waitForEvent('filechooser');
  await openSavedData(fresh);
  await fresh.getByRole('button', { name: 'Open saved file', exact: true }).click();
  await (await chooser).setFiles(file);
  await expect(fresh.getByRole('status').filter({ hasText: 'Imported' })).toContainText('Imported export.json.');
  await expect(banner(fresh)).toHaveText('Imported from a file.');
  await expect(fresh.getByLabel('Plan set name')).toHaveValue('Exported set');
  await expect(fresh.getByRole('button', { name: 'Employee Only' })).toHaveAttribute('aria-pressed', 'true');
  expect(seen).toEqual([]);
  await ctx.close();
});

test('the bundled sample workspace file imports without problems', async ({ page }, testInfo) => {
  await gotoApp(page);
  await setName(page, 'Something else');
  const chooser = page.waitForEvent('filechooser');
  await openSavedData(page);
  await page.getByRole('button', { name: 'Open saved file', exact: true }).click();
  await (await chooser).setFiles(path.join(__dirname, '../../data/sample-workspace.json'));
  await expect(page.getByRole('status').filter({ hasText: 'Imported' })).toContainText('Imported sample-workspace.json.');
  await expect(page.getByLabel('Plan set name')).toHaveValue(sampleWorkspace().planSet.name);
  void testInfo;
});

test('importing a malformed file shows the problems and changes nothing', async ({ page }) => {
  await gotoApp(page);
  await setName(page, 'Keep me');
  const before = await summaryRows(page);
  await openSavedData(page);
  const importButton = page.getByRole('button', { name: 'Open saved file', exact: true });

  const bad = (name: string, content: string) => ({ name, mimeType: 'application/json', buffer: Buffer.from(content) });
  for (const [file, expected] of [
    [bad('broken.json', '{ not json'), /broken\.json is not valid JSON/],
    [bad('wrong.json', JSON.stringify({ schemaVersion: 1, planSet: { name: 'x', plans: [] } })), /Could not import wrong\.json/],
    [bad('array.json', '[1,2,3]'), /Could not import array\.json/],
  ] as const) {
    const chooser = page.waitForEvent('filechooser');
    await importButton.click();
    await (await chooser).setFiles(file);
    const alert = alerts(page);
    await expect(alert).toBeVisible();
    await expect(alert).toContainText(expected);
    await expect(page.getByLabel('Plan set name')).toHaveValue('Keep me');
    expect(await summaryRows(page)).toEqual(before);
    await expect(banner(page)).not.toHaveText('Imported from a file.');
    await alert.getByRole('button', { name: 'Dismiss' }).click();
    await expect(alert).toHaveCount(0);
  }
});

test('Load sample and Reset restore the fictional sample (after a confirm)', async ({ page }) => {
  await gotoApp(page);
  await setName(page, 'Changed once');
  await page.getByRole('button', { name: 'Employee Only' }).click();

  // Declining the confirm changes nothing.
  page.once('dialog', (d) => void d.dismiss());
  await openSavedData(page);
  await page.getByRole('button', { name: 'Load sample' }).click();
  await expect(page.getByLabel('Plan set name')).toHaveValue('Changed once');

  page.once('dialog', (d) => void d.accept());
  await openSavedData(page);
  await page.getByRole('button', { name: 'Load sample' }).click();
  await expect(page.getByLabel('Plan set name')).toHaveValue(sampleWorkspace().planSet.name);
  await expect(page.getByRole('button', { name: 'Employee + Family' })).toHaveAttribute('aria-pressed', 'true');
  await expect(banner(page)).toHaveText(SAMPLE_BANNER);

  await setName(page, 'Changed twice');
  await savedWorkspace(page, (ws) => ws.planSet.name === 'Changed twice');
  page.once('dialog', (d) => void d.accept());
  await openSavedData(page);
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(page.getByLabel('Plan set name')).toHaveValue(sampleWorkspace().planSet.name);
  await expect(banner(page)).toHaveText(SAMPLE_BANNER);
  // What is saved now is the sample, not the discarded edit.
  await savedWorkspace(page, (ws) => ws.planSet.name === sampleWorkspace().planSet.name);
});

test('Reset goes back to the local preset when there is one', async ({ page }) => {
  const preset = sampleWorkspace();
  preset.planSet.name = 'Preset after reset';
  await routePreset(page, preset);
  await seedStorage(page, sampleWorkspace());
  await gotoApp(page);
  await expect(banner(page)).toHaveText('Restored from this browser.');
  page.once('dialog', (d) => void d.accept());
  await openSavedData(page);
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(page.getByLabel('Plan set name')).toHaveValue('Preset after reset');
  await expect(banner(page)).toHaveText('Loaded from your local preset.');
});

test('choosing a PDF under "Open saved file" points to the SBC import instead of a parse error', async ({ page }) => {
  await gotoApp(page);
  const before = await simRows(page);
  const chooser = page.waitForEvent('filechooser');
  await openSavedData(page);
  await page.getByRole('button', { name: 'Open saved file', exact: true }).click();
  await (await chooser).setFiles({ name: 'plan-sbc.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') });
  const alert = page.getByRole('alert').filter({ hasText: 'plan-sbc.pdf is a PDF' });
  await expect(alert).toContainText('Import plan PDFs');
  expect(await simRows(page)).toEqual(before);
});
