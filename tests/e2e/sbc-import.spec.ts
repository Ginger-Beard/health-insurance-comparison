import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { alerts, editor, expect, gotoApp, keepSamplePlans, summaryRows, test } from './helpers';
import type { Page } from '@playwright/test';
import { parseSbcPlainText } from '../../lib/sbc/layout';
import { renderSbcPdf, renderTextlessPdf } from '../sbc/pdf-fixture';

// These tests also cover the detailed estimate, which is hidden unless enabled.
test.use({ detailed: true });

const FIXTURE = path.join(__dirname, '../sbc/fixtures/northwind-gold-ppo.txt');
const HSA_FIXTURE = path.join(__dirname, '../sbc/fixtures/bluepeak-hsa-3200.txt');
const EPO_FIXTURE = path.join(__dirname, '../sbc/fixtures/harborline-select-epo.txt');

// Generated once, into the OS temp dir (never into the repo).
let dir: string;
let sbcPdf: Buffer;
let textless: Buffer;
let hsaPdf: Buffer;
let epoPdf: Buffer;
test.beforeAll(() => {
  hsaPdf = Buffer.from(renderSbcPdf(parseSbcPlainText(fs.readFileSync(HSA_FIXTURE, 'utf8'))).bytes);
  epoPdf = Buffer.from(renderSbcPdf(parseSbcPlainText(fs.readFileSync(EPO_FIXTURE, 'utf8'))).bytes);
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sbc-e2e-'));
  sbcPdf = Buffer.from(renderSbcPdf(parseSbcPlainText(fs.readFileSync(FIXTURE, 'utf8'))).bytes);
  textless = Buffer.from(renderTextlessPdf());
  fs.writeFileSync(path.join(dir, 'synthetic-sbc.pdf'), sbcPdf);
});
test.afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const upload = (page: import('@playwright/test').Page, file: { name: string; mimeType: string; buffer: Buffer }) =>
  page.getByTestId('sbc-file-input').setInputFiles(file);

test('importing a synthetic SBC PDF opens the editor with a summary and review banner, and saves', async ({ page }) => {
  const workers: string[] = [];
  page.on('worker', (w) => workers.push(w.url()));
  const workerRequests: string[] = [];
  page.on('request', (r) => {
    if (/pdf\.worker/.test(r.url())) workerRequests.push(r.url());
  });
  await gotoApp(page);
  await upload(page, { name: 'synthetic-sbc.pdf', mimeType: 'application/pdf', buffer: sbcPdf });

  const dlg = editor(page);
  await expect(dlg).toBeVisible({ timeout: 20_000 });
  await expect(dlg.getByText(/^Read \d+ fields? from the SBC; \d+ needs? your review\.$/)).toBeVisible();
  await expect(dlg.getByText(/fields? needs? your review$/).first()).toBeVisible();
  await expect(dlg.getByText(/An SBC never lists premiums/)).toBeVisible();
  await expect(dlg.getByLabel('Plan name')).toHaveValue(/Gold PPO/);
  // Only what needs attention is shown: the plan type is stated on this SBC, so it is not asked;
  // HSA eligibility cannot be inferred for a PPO, so it is; premiums are asked for the chosen level only.
  await expect(dlg.getByLabel('Plan type')).toHaveCount(0);
  await expect(dlg.getByRole('checkbox', { name: /HSA-eligible/ })).toBeVisible();
  await expect(dlg.getByLabel('Deductible: individual')).toHaveCount(0);
  await expect(dlg.getByLabel('Employee Only: premium per paycheck')).toBeHidden();
  await dlg.getByRole('button', { name: 'Show every field' }).click();
  await expect(dlg.getByLabel('Deductible: individual')).toHaveValue('1500');
  await expect(dlg.getByLabel('Deductible: family')).toHaveValue('3000');

  // The PDF worker comes from this site, not from a CDN.
  const origin = new URL(page.url()).origin;
  expect(workerRequests.length).toBeGreaterThan(0);
  for (const u of workerRequests) expect(new URL(u).origin).toBe(origin);
  for (const u of workers) expect(new URL(u).origin).toBe(origin);

  // Premiums are never on an SBC: enter one and save.
  const name = await dlg.getByLabel('Plan name').inputValue();
  await dlg.getByLabel('Employee + Family: premium per paycheck').fill('275');
  await dlg.getByRole('button', { name: 'Add plan' }).click();
  await expect(dlg).toHaveCount(0);
  // The first import replaces the fictional sample plans, and says so with an Undo.
  await expect(page.getByTestId('sample-removed')).toContainText('Sample plans removed');
  await expect(page.getByRole('heading', { level: 3, name })).toBeVisible();
  await expect(page.getByRole('heading', { level: 3, name: 'Sample Copay EPO' })).toHaveCount(0);
  await expect(page.getByTestId('figures-row')).toHaveCount(1);
  await expect(page.getByTestId('workspace-source')).toHaveText('Your plans, saved in this browser.');
  // Undo puts the sample plans back in front of the imported one.
  await keepSamplePlans(page);
  const rows = await summaryRows(page);
  expect(rows).toHaveLength(5);
  expect(rows.find((r) => r.name === name)?.premiums).toBe(275 * 26);
});

test('a file that is not a PDF gets a friendly error and no editor', async ({ page }) => {
  await gotoApp(page);
  await upload(page, { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello, this is not a pdf') });
  await expect(alerts(page).filter({ hasText: 'That file is not a PDF' })).toBeVisible();
  await expect(editor(page)).toHaveCount(0);
  // The button is usable again afterwards.
  await expect(page.getByRole('button', { name: 'Import from SBC (PDF)' })).toBeEnabled();
});

test('a PDF with no text layer gets a friendly error', async ({ page }) => {
  await gotoApp(page);
  await upload(page, { name: 'scan.pdf', mimeType: 'application/pdf', buffer: textless });
  await expect(alerts(page).filter({ hasText: 'no text layer' })).toBeVisible({ timeout: 20_000 });
  await expect(editor(page)).toHaveCount(0);
});

test('a PDF that is not an SBC is told so', async ({ page }) => {
  // A tiny valid PDF with text but no SBC tables.
  const body = 'BT /F1 12 Tf 40 700 Td (Just a short letter about lunch plans for the team on Friday, nothing about health coverage.) Tj ET';
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [4 0 R] /Count 1 >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>',
    `<< /Length ${body.length} >>\nstream\n${body}\nendstream`,
  ];
  let out = '%PDF-1.4\n';
  const offs: number[] = [];
  objs.forEach((o, i) => {
    offs.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const x = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  await gotoApp(page);
  await upload(page, { name: 'letter.pdf', mimeType: 'application/pdf', buffer: Buffer.from(out, 'latin1') });
  await expect(alerts(page).filter({ hasText: 'does not look like a Summary of Benefits' })).toBeVisible({ timeout: 20_000 });
});

const pdf = (name: string, buffer: Buffer) => ({ name, mimeType: 'application/pdf', buffer });

async function fillPremiumAndAdd(page: Page) {
  const dlg = editor(page);
  await dlg.getByLabel('Employee + Family: premium per paycheck').fill('200');
  await dlg.getByRole('button', { name: 'Add plan' }).click();
}

test('several SBC PDFs at once are reviewed one after another, with "Accept the rest"', async ({ page }) => {
  await gotoApp(page);
  await page.getByTestId('sbc-file-input').setInputFiles([pdf('gold.pdf', sbcPdf), pdf('hsa.pdf', hsaPdf), pdf('epo.pdf', epoPdf)]);

  const dlg = editor(page);
  await expect(dlg).toBeVisible({ timeout: 30_000 });
  await expect(dlg.getByTestId('import-position')).toHaveText('Plan 1 of 3: gold.pdf');
  // "Accept the rest" clears every remaining review flag in one go.
  await expect(dlg.getByText(/fields? needs? your review$/)).toBeVisible();
  await dlg.getByRole('button', { name: 'Accept the rest' }).click();
  await expect(dlg.getByText('All flagged fields reviewed.')).toBeVisible();
  await expect(dlg.getByText('Looks right')).toHaveCount(0);
  await fillPremiumAndAdd(page);

  // The second file opens by itself. An HDHP above the IRS minimum with visits after the
  // deductible is taken as HSA-eligible without asking.
  await expect(dlg.getByTestId('import-position')).toHaveText('Plan 2 of 3: hsa.pdf');
  await expect(dlg.getByRole('checkbox', { name: /HSA-eligible/ })).toHaveCount(0);
  await expect(dlg.getByLabel('Employee + Family: employer HSA per year')).toBeVisible();
  await fillPremiumAndAdd(page);

  // Skipping one (Cancel) moves on to the next without adding it.
  await expect(dlg.getByTestId('import-position')).toHaveText('Plan 3 of 3: epo.pdf');
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  await expect(dlg).toHaveCount(0);

  // The first import replaced the sample plans; the second was added to it.
  const rows = await summaryRows(page);
  expect(rows).toHaveLength(2);
  const names = rows.map((r) => r.name);
  expect(names.some((n) => /Gold PPO/.test(n))).toBe(true);
  expect(names.some((n) => /HSA 3200|HDHP 3200/.test(n))).toBe(true);
  expect(names.some((n) => /Select EPO/.test(n))).toBe(false);
});

test('an imported plan named like a network, or like a loaded plan, gets a name from its type and deductible', async ({ page }) => {
  await gotoApp(page);
  await page.getByTestId('sbc-file-input').setInputFiles(pdf('gold.pdf', sbcPdf));
  const dlg = editor(page);
  await expect(dlg).toBeVisible({ timeout: 20_000 });
  const first = await dlg.getByLabel('Plan name').inputValue();
  await fillPremiumAndAdd(page);
  await expect(dlg).toHaveCount(0);

  // The same SBC again: the name would duplicate, so "PPO 1500" is proposed and flagged.
  await page.getByTestId('sbc-file-input').setInputFiles(pdf('gold-again.pdf', sbcPdf));
  await expect(dlg).toBeVisible({ timeout: 20_000 });
  await expect(dlg.getByLabel('Plan name')).toHaveValue('PPO 1500');
  await expect(dlg.getByText(`A plan called "${first}" is already loaded.`, { exact: false })).toBeVisible();
});

test('a failed file among several is reported by name and the others still open', async ({ page }) => {
  await gotoApp(page);
  await page.getByTestId('sbc-file-input').setInputFiles([pdf('scan.pdf', textless), pdf('gold.pdf', sbcPdf)]);
  await expect(alerts(page).filter({ hasText: 'scan.pdf: This PDF has no text layer' })).toBeVisible({ timeout: 20_000 });
  await expect(editor(page)).toBeVisible({ timeout: 20_000 });
  await expect(editor(page).getByLabel('Plan name')).toHaveValue(/Gold PPO/);
});
