import { alerts, banner, expect, gotoApp, routePreset, sampleWorkspace, seedStorage, summaryRows, test } from './helpers';

// These tests also cover the detailed estimate, which is hidden unless enabled.
test.use({ detailed: true });

function smallPreset() {
  const ws = sampleWorkspace();
  ws.planSet.name = 'Preset Test Set';
  ws.planSet.plans = ws.planSet.plans.slice(0, 2);
  return ws;
}

test('a local preset is loaded when the browser has no saved workspace', async ({ page }) => {
  await routePreset(page, smallPreset());
  await gotoApp(page);
  await expect(banner(page)).toHaveText('Loaded from your local preset.');
  await expect(page.getByText('Preset Test Set: Copay EPO vs Choice PPO', { exact: true })).toBeVisible();
  expect(await summaryRows(page)).toHaveLength(2);
});

test('a saved workspace wins over the local preset', async ({ page }) => {
  const stored = sampleWorkspace();
  stored.planSet.name = 'Stored Set';
  await routePreset(page, smallPreset());
  await seedStorage(page, stored);
  await gotoApp(page);
  await expect(banner(page)).toHaveText('Restored from this browser.');
  await expect(page.getByLabel('Plan set name')).toHaveValue('Stored Set');
  expect(await summaryRows(page)).toHaveLength(4);
});

test('an invalid local preset is ignored quietly', async ({ page }) => {
  await page.route('**/local/workspace.json', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{"nope":true}' }));
  const warnings: string[] = [];
  page.on('console', (m) => m.type() === 'warning' && warnings.push(m.text()));
  await gotoApp(page);
  await expect(banner(page)).toHaveText('Showing the fictional sample plans.');
  await expect(alerts(page)).toHaveCount(0);
  expect(await summaryRows(page)).toHaveLength(4);
});

test('a preset that is not JSON (an SPA-style HTML fallback) is ignored quietly', async ({ page }) => {
  await page.route('**/local/workspace.json', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>x</title>' }));
  await gotoApp(page);
  await expect(banner(page)).toHaveText('Showing the fictional sample plans.');
  await expect(alerts(page)).toHaveCount(0);
});
