// Check desktop fit against the actual loopback RAM-only preview, including translated screens.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

(async () => {
  const { flowCopy } = await import(pathToFileURL(path.resolve('dashboard/src/components/onboarding/flowCopy.js')));
  const { copyFor } = await import(pathToFileURL(path.resolve('dashboard/src/components/auth/onboardingCopy.js')));
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  const shots = path.resolve('.impeccable/review');
  fs.mkdirSync(shots, { recursive: true });
  try {
    for (const [width, height, language] of [[1024, 768, 'en'], [1280, 600, 'en'], [1280, 600, 'te'], [1440, 720, 'te'], [1480, 776, 'te'], [1848, 960, 'en']]) {
      const context = await browser.newContext({ viewport: { width, height }, permissions: ['microphone'], reducedMotion: 'reduce' });
      const page = await context.newPage();
      const errors = [];
      const external = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.route('**/*', (route) => {
        if (new URL(route.request().url()).origin !== 'http://127.0.0.1:4174') { external.push(route.request().url()); return route.abort(); }
        return route.continue();
      });
      await page.addInitScript(() => { Object.defineProperty(window, 'speechSynthesis', { value: { cancel() {}, speak() {} } }); });
      const c = flowCopy[language];
      const copy = copyFor(language);
      const fit = async (screen, buttonName) => {
        await page.mouse.move(0, 0);
        const result = await page.evaluate(() => ({ viewport: innerHeight, pageHeight: document.documentElement.scrollHeight, pageWidth: document.documentElement.scrollWidth, root: document.querySelector('.ob-root').getBoundingClientRect().height }));
        assert(result.pageHeight <= height + 1, `${width}x${height} ${language} ${screen}: page overflows vertically (${result.pageHeight})`);
        assert(result.pageWidth <= width, `${screen}: no horizontal overflow`);
        assert(Math.abs(result.root - height) <= 1, `${screen}: root is one viewport high`);
        const button = page.getByRole('button', { name: buttonName, exact: true });
        await button.waitFor();
        const rect = await button.boundingBox();
        assert(rect.y >= 0 && rect.y + rect.height <= height, `${screen}: ${buttonName} fully visible without scrolling`);
        assert(await button.evaluate((element) => {
          const box = element.getBoundingClientRect();
          return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.closest('button') === element;
        }), `${screen}: primary action is unobstructed`);
        if ([1280, 1440, 1848].includes(width)) await page.screenshot({ path: path.join(shots, `fit-${width}-${height}-${language}-${screen}.png`) });
      };
      await page.goto('http://127.0.0.1:4174/demo/reset');
      await page.getByRole('button', { name: 'Get started', exact: true }).waitFor();
      await fit('welcome', 'Get started');
      await page.getByRole('button', { name: 'Get started', exact: true }).click();
      await page.getByRole('button', { name: copy.label, exact: true }).click();
      await fit('language', c.continue);
      await page.getByRole('button', { name: c.continue, exact: true }).click();
      await fit('auth', 'Continue with local demo');
      await page.getByRole('button', { name: 'Continue with local demo', exact: true }).click();
      await fit('mic-idle', c.enable);
      await page.getByRole('button', { name: c.enable, exact: true }).click();
      await page.getByRole('button', { name: c.muteMic, exact: true }).waitFor();
      await fit('mic-active', c.works);
      await page.getByRole('button', { name: c.works, exact: true }).click();
      await page.getByLabel(c.shop, { exact: true }).fill('Local Textile Demo');
      for (const label of [c.shop, c.owner, c.phone]) {
        const rect = await page.getByLabel(label, { exact: true }).boundingBox();
        assert(rect.y >= 0 && rect.y + rect.height <= height, `Setup field ${label} visible`);
        assert(await page.getByLabel(label, { exact: true }).evaluate((field) => {
          const box = field.getBoundingClientRect();
          return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === field;
        }), `Setup field ${label} unobstructed`);
      }
      await fit('setup', c.continue);
      await page.getByRole('button', { name: c.continue, exact: true }).click();
      const previewLabel = language === 'te' ? 'బిల్లు చూడండి' : 'Preview my invoice';
      await fit('sale-empty', previewLabel);
      const preview = page.getByRole('button', { name: previewLabel, exact: true });
      assert.equal(await preview.evaluate((e) => getComputedStyle(e).backgroundColor), 'rgb(23, 100, 95)', 'Preview is deep teal even before typing');
      assert.notEqual(await preview.evaluate((e) => getComputedStyle(e).boxShadow), 'none', 'Preview has tactile elevation');
      await page.locator('#practice-sale').fill('Sold 10 jean jackets for 1000 cash');
      await fit('sale-typed', previewLabel);
      const restShadow = await preview.evaluate((e) => getComputedStyle(e).boxShadow);
      await preview.hover();
      const hoverShadow = await preview.evaluate((e) => getComputedStyle(e).boxShadow);
      assert.notEqual(hoverShadow, restShadow, 'Hover adds tactile depth');
      await page.mouse.down();
      assert.notEqual(await preview.evaluate((e) => getComputedStyle(e).boxShadow), hoverShadow, 'Press visibly depresses the button');
      await page.mouse.up();
      await fit('draft', c.approve);
      assert((await page.locator('.ob-demo-invoice').innerText()).includes('jean jackets'));
      await page.getByRole('button', { name: c.approve, exact: true }).click();
      await page.locator('.ob-demo-card .ob-primary:not([disabled])').waitFor();
      await fit('approved', c.readyNext);
      await page.getByRole('button', { name: c.readyNext, exact: true }).click();
      await fit('ready', c.open);
      assert.deepEqual(errors, []);
      assert.deepEqual(external, []);
      await context.close();
      console.log(`PASS ${width}x${height} ${language}: every desktop step fits one viewport; primary actions visible/uncovered; teal tactile preview; no external requests`);
    }
  } finally { await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
