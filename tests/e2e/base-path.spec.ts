import * as fs from 'node:fs';
import * as path from 'node:path';
import { alerts, banner, editor, expect, gotoApp, routePreset, sampleWorkspace, summaryRows, test } from './helpers';
import { parseSbcPlainText } from '../../lib/sbc/layout';
import { renderSbcPdf } from '../sbc/pdf-fixture';

// These tests also cover the detailed estimate, which is hidden unless enabled.
test.use({ detailed: true });

// The root project serves out/ at "/" and a second build (NEXT_PUBLIC_BASE_PATH=/demo, made by
// tests/e2e/build-demo.mjs into .next-demo/) at "/demo/". `npm run test:e2e` builds both. If
// .next-demo/ is missing (only `npx playwright test` was run) these tests are skipped.
const demoBuilt = fs.existsSync(path.join(__dirname, '../../.next-demo/index.html'));
test.skip(!demoBuilt, 'run `node tests/e2e/build-demo.mjs` (or npm run test:e2e) first to build the /demo copy');

test('the app, its assets, the preset URL and the PDF worker all resolve under the base path', async ({ page, baseURL }) => {
  const requests: string[] = [];
  page.on('request', (r) => {
    if (r.url().startsWith(baseURL!)) requests.push(new URL(r.url()).pathname);
  });

  const preset = sampleWorkspace();
  preset.planSet.name = 'Demo Preset Set';
  await routePreset(page, preset, '**/demo/local/workspace.json');
  await gotoApp(page, '/demo/');
  await expect(banner(page)).toHaveText('Loaded from your local preset.');
  await expect(page.getByLabel('Plan set name')).toHaveValue('Demo Preset Set');
  expect(await summaryRows(page)).toHaveLength(4);

  // Everything the page asked for lives under /demo/, and the preset was fetched there.
  expect(requests.length).toBeGreaterThan(3);
  expect(requests.filter((p) => !p.startsWith('/demo/'))).toEqual([]);
  expect(requests).toContain('/demo/local/workspace.json');
  expect(requests.some((p) => p.startsWith('/demo/_next/static/'))).toBe(true);

  // The SBC reader (and its worker) are lazy-loaded; they must come from under the prefix too.
  const sbc = Buffer.from(renderSbcPdf(parseSbcPlainText(fs.readFileSync(path.join(__dirname, '../sbc/fixtures/northwind-gold-ppo.txt'), 'utf8'))).bytes);
  await page.getByTestId('sbc-file-input').setInputFiles({ name: 'synthetic.pdf', mimeType: 'application/pdf', buffer: sbc });
  await expect(editor(page)).toBeVisible({ timeout: 20_000 });
  const worker = requests.filter((p) => /pdf\.worker/.test(p));
  expect(worker.length).toBeGreaterThan(0);
  for (const p of worker) expect(p.startsWith('/demo/_next/')).toBe(true);
  expect(requests.filter((p) => !p.startsWith('/demo/'))).toEqual([]);
});

test('without a preset the demo copy shows the sample and the 404 stays invisible', async ({ page }) => {
  await gotoApp(page, '/demo/');
  await expect(banner(page)).toHaveText('Showing the fictional sample plans.');
  await expect(alerts(page)).toHaveCount(0);
});

test('a missing asset under the prefix is a real 404, not the app shell', async ({ request }) => {
  const res = await request.get('/demo/_next/nonexistent.js');
  expect(res.status()).toBe(404);
  const home = await request.get('/demo/');
  expect(home.status()).toBe(200);
  expect(await home.text()).toContain('/demo/_next/static/');
});
