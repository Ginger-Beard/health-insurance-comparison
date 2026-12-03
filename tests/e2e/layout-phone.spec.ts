import type { Page } from '@playwright/test';
import { editor, expand, expect, gotoApp, openAbout, openCare, openExactCare, openExpectedCare, openNetworkPrices, openOdds, openOptions, openPrices, test, useDetailed } from './helpers';

// These tests also cover the detailed estimate, which is hidden unless enabled.
test.use({ detailed: true });

const WIDTHS = [360, 390, 412];

async function overflow(page: Page) {
  return page.evaluate(() => ({
    doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    body: document.body.scrollWidth - document.documentElement.clientWidth,
    inner: window.innerWidth,
  }));
}

/**
 * Elements that stick out past the right edge of the screen without a scroller of their own
 * (the page's own `overflow-x-hidden` would hide that from the scroll-width check, cutting content off).
 */
async function clippedElements(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const out: string[] = [];
    const scroller = (el: Element) => {
      for (let p = el.parentElement; p && p.tagName !== 'MAIN'; p = p.parentElement) {
        const ox = getComputedStyle(p).overflowX;
        if (ox === 'auto' || ox === 'scroll') return true;
      }
      return false;
    };
    for (const el of Array.from(document.querySelectorAll('main *, [role="dialog"] *'))) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.right > vw + 1 && !scroller(el) && getComputedStyle(el).position !== 'fixed') {
        out.push(`${el.tagName.toLowerCase()}.${String((el as HTMLElement).className).slice(0, 60)} right=${Math.round(r.right)} text="${(el.textContent || '').slice(0, 30)}"`);
      }
    }
    return out.slice(0, 8);
  });
}

test.describe('phone layout', () => {
  test.skip(({ isMobile }) => !isMobile, 'phone project only');

  for (const width of WIDTHS) {
    test(`no horizontal page scroll at ${width}px on first load and with every panel open`, async ({ page }) => {
      await page.setViewportSize({ width, height: 800 });
      await gotoApp(page);
      let o = await overflow(page);
      expect(o.doc, `document wider than the viewport by ${o.doc}px`).toBeLessThanOrEqual(0);
      expect(o.body).toBeLessThanOrEqual(0);
      expect(await clippedElements(page), 'content cut off at the right edge').toEqual([]);

      // Population estimate with its panels open.
      await openExpectedCare(page);
      await openOptions(page);
      await openNetworkPrices(page);
      await openAbout(page);
      await expand(page, 'More detail: how often');
      await expand(page, 'More detail: average year');
      await expand(page, 'All simulated figures');
      await page.getByRole('button', { name: /^Line by line: two example households/ }).first().click();
      o = await overflow(page);
      expect(o.doc, `document wider than the viewport by ${o.doc}px with the population panels open`).toBeLessThanOrEqual(0);
      expect(await clippedElements(page), 'content cut off at the right edge with the population panels open').toEqual([]);

      // Then the detailed estimate with every Advanced panel open.
      await useDetailed(page);
      await openOdds(page);
      await openPrices(page);
      await openCare(page);
      await openExactCare(page);
      await expand(page, 'Care you told us to expect');
      await expand(page, 'All simulated figures');
      o = await overflow(page);
      expect(o.doc, `document wider than the viewport by ${o.doc}px after opening panels`).toBeLessThanOrEqual(0);
      expect(await clippedElements(page), 'content cut off at the right edge after opening panels').toEqual([]);

      await page.getByRole('button', { name: 'Enter tax rates myself' }).click();
      o = await overflow(page);
      expect(o.doc).toBeLessThanOrEqual(0);
    });

    test(`the plan editor fits and scrolls at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 700 });
      await gotoApp(page);
      await page.getByRole('button', { name: 'Add a plan' }).click();
      const dlg = editor(page);
      await expect(dlg).toBeVisible();
      let o = await overflow(page);
      expect(o.doc).toBeLessThanOrEqual(0);

      // The dialog itself and its scrolling body have no sideways overflow.
      const inner = await dlg.evaluate((el) => {
        const body = el.querySelector<HTMLElement>('.overflow-y-auto')!;
        return { dlg: el.scrollWidth - el.clientWidth, body: body.scrollWidth - body.clientWidth, canScroll: body.scrollHeight > body.clientHeight };
      });
      expect(await clippedElements(page), 'editor content cut off at the right edge').toEqual([]);
      expect(inner.dlg).toBeLessThanOrEqual(0);
      expect(inner.body).toBeLessThanOrEqual(0);
      expect(inner.canScroll).toBe(true);

      // Footer buttons are on screen without scrolling; a field at the bottom can be reached.
      const save = dlg.getByRole('button', { name: 'Add plan' });
      await expect(save).toBeInViewport();
      await expect(dlg.getByRole('button', { name: 'Cancel' })).toBeInViewport();
      const last = dlg.getByRole('button', { name: '+ Add a note' });
      await last.scrollIntoViewIfNeeded();
      await expect(last).toBeInViewport();
      await dlg.getByLabel('Mail-order').count();
      o = await overflow(page);
      expect(o.doc).toBeLessThanOrEqual(0);

      // And it works: tap Save on a valid plan.
      await dlg.getByLabel('Plan name').fill('Phone plan');
      await dlg.getByLabel('Deductible: individual').fill('500');
      await dlg.getByLabel('Deductible: family').fill('1000');
      await dlg.getByLabel('Out-of-pocket max: individual').fill('2000');
      await dlg.getByLabel('Out-of-pocket max: family').fill('4000');
      await save.tap();
      await expect(dlg).toHaveCount(0);
      await expect(page.getByRole('heading', { level: 3, name: 'Phone plan' })).toBeVisible();
      o = await overflow(page);
      expect(o.doc).toBeLessThanOrEqual(0);
    });
  }
});
