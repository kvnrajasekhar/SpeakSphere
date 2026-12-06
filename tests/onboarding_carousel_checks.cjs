// Run against the RAM-only server: node scripts/local_onboarding_demo.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const shots = path.resolve('.impeccable/review');
  fs.mkdirSync(shots, { recursive: true });
  try {
    for (const [width, height] of [[320, 740], [390, 844], [1024, 768], [1280, 900], [1440, 900], [1848, 960]]) {
      const context = await browser.newContext({ viewport: { width, height } });
      const page = await context.newPage();
      await page.goto('http://127.0.0.1:4174/demo/reset');
      await page.getByRole('button', { name: 'Get started', exact: true }).waitFor();
      assert.equal(await page.getByRole('button', { name: /(?:Play|Pause) welcome carousel/ }).count(), 0);
      const leaks = () => page.locator('.ob-slides').evaluate((stage) => {
        const bounds = stage.getBoundingClientRect();
        const exposed = [];
        // Hit testing catches actual painted slides over adjacent panes, including transforms.
        for (let y = 12; y < innerHeight; y += 32) {
          for (let x = 12; x < innerWidth; x += 32) {
            // Browser hit testing rounds fractional grid edges to device pixels.
            if (x >= bounds.left - 1 && x < bounds.right + 1 && y >= bounds.top - 1 && y < bounds.bottom + 1) continue;
            if (document.elementsFromPoint(x, y).some((node) => node.closest('.ob-slide-track'))) exposed.push({ x, y });
          }
        }
        return exposed;
      });
      const start = page.getByRole('button', { name: 'Get started', exact: true });
      const buttonBounds = await start.boundingBox();
      for (const slide of [1, 2, 3]) {
        await page.getByRole('button', { name: `Welcome slide ${slide}`, exact: true }).click();
        for (const delay of [0, 70, 180]) {
          if (delay) await page.waitForTimeout(delay);
          assert.deepEqual(await leaks(), [], `${width}px slide ${slide}: no painted slide outside its pane, including during transition`);
        }
        const after = await start.boundingBox();
        assert.deepEqual(after, buttonBounds, 'CTA stays stationary across slides');
        assert(after.y >= 0 && after.y + after.height <= height, 'CTA remains inside viewport');
        assert(await start.evaluate((button) => {
          const rect = button.getBoundingClientRect();
          return document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)?.closest('button') === button;
        }), 'CTA is not covered');
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'No horizontal page overflow');
        if (width === 390 || width === 1848) await page.screenshot({ path: path.join(shots, `carousel-${width}-slide-${slide}.png`), fullPage: true });
        if (width === 1848 && slide === 2) {
          // Prove this test detects the original defect rather than just accepting the new CSS.
          await page.evaluate(() => { const style = document.createElement('style'); style.id = 'reproduce-carousel-leak'; style.textContent = '.ob-slides { overflow: visible !important; }'; document.head.append(style); });
          assert((await leaks()).length > 0, 'Regression guard detects the original leaking track');
          await page.evaluate(() => document.querySelector('#reproduce-carousel-leak').remove());
          assert.deepEqual(await leaks(), []);
        }
      }
      // Move off the carousel so hover does not suppress automatic transitions.
      await page.mouse.move(0, 0);
      const label = await page.locator('.ob-pagination [aria-current]').getAttribute('aria-label');
      await page.waitForTimeout(5200);
      assert.notEqual(await page.locator('.ob-pagination [aria-current]').getAttribute('aria-label'), label, 'Automatic advancement still works without playback buttons');
      assert.deepEqual(await leaks(), [], 'Automatic transitions stay inside the pane');
      await context.close();
      console.log(`PASS ${width}x${height}: all slides, transition clipping, stationary uncovered CTA, no playback buttons, automatic advance`);
    }
  } finally { await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
