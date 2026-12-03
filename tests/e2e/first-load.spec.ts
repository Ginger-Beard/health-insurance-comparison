import { alerts, banner, expect, gotoApp, SAMPLE_BANNER, simRows, summaryRows, test } from './helpers';

// These tests also cover the detailed estimate, which is hidden unless enabled.
test.use({ detailed: true });

test('first load shows the fictional sample, sorted, with one Lowest badge and no errors', async ({ page }) => {
  const presetProbe = page.waitForResponse((r) => r.url().endsWith('/local/workspace.json'));
  await gotoApp(page);
  await expect(banner(page)).toHaveText(SAMPLE_BANNER);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Health Plan Cost Comparison');
  await expect(page.getByText('Sample Employer 2027: Copay EPO vs Choice PPO vs Value PPO vs HSA Saver')).toBeVisible();

  // The optional private preset is absent: a plain 404, and nothing about it is shown to the user.
  expect((await presetProbe).status()).toBe(404);
  await expect(alerts(page)).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(/\b404\b|not found|failed to load/i);

  // The headline table: simulated figures, lowest average first, one "Lowest" badge.
  const sim = await simRows(page);
  expect(sim).toHaveLength(4);
  const means = sim.map((r) => r.mean);
  expect(means).toEqual([...means].sort((a, b) => a - b));
  await expect(page.getByText('Lowest', { exact: true })).toHaveCount(1);
  expect(sim.filter((r) => r.lowest).map((r) => r.name)).toEqual([sim[0].name]);
  expect(sim.map((r) => r.name).sort()).toEqual(['Sample Choice PPO', 'Sample Copay EPO', 'Sample HSA Saver', 'Sample Value PPO']);
  const shares = sim.reduce((a, r) => a + r.cheapestIn, 0);
  expect(shares).toBeGreaterThan(98);
  expect(shares).toBeLessThan(102);

  // The planned-care breakdown (one click away) is sorted too.
  const rows = await summaryRows(page);
  expect(rows).toHaveLength(4);
  const totals = rows.map((r) => r.total);
  expect(totals).toEqual([...totals].sort((a, b) => a - b));

  // The plan cards and the odds section are there too.
  await expect(page.getByRole('heading', { level: 3, name: /^Sample (Copay EPO|Choice PPO|Value PPO|HSA Saver)$/ })).toHaveCount(4);
});

test('the footer links to the project and its contribution guide', async ({ page }) => {
  await gotoApp(page);
  const links = page.getByTestId('project-links');
  await expect(links).toContainText('give it a star');
  await expect(page.getByRole('link', { name: 'View the project on GitHub' })).toHaveAttribute(
    'href',
    'https://github.com/Ginger-Beard/health-insurance-comparison',
  );
  await expect(page.getByRole('link', { name: 'Read the contribution guide' })).toHaveAttribute(
    'href',
    'https://github.com/Ginger-Beard/health-insurance-comparison/blob/main/CONTRIBUTING.md',
  );
});
