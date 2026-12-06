// Exercise the running RAM-only preview, without intercepting its local API.
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    const outside = [];
    const errors = [];
    const mutations = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route('**/*', (route) => {
      const request = route.request();
      if (new URL(request.url()).origin !== 'http://127.0.0.1:4174') { outside.push(request.url()); return route.abort(); }
      if (request.method() === 'POST') mutations.push(new URL(request.url()).pathname);
      return route.continue();
    });
    await page.goto('http://127.0.0.1:4174/dashboard/');
    await page.getByRole('button', { name: 'Get started', exact: true }).click();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    const demoButton = page.getByRole('button', { name: 'Continue with local demo', exact: true });
    await demoButton.waitFor();
    await page.mouse.move(0, 0);
    assert.equal(await demoButton.evaluate((e) => getComputedStyle(e).backgroundColor), 'rgb(255, 104, 69)');
    await demoButton.click();
    await page.getByRole('button', { name: 'Skip mic', exact: true }).click();
    await page.getByLabel('Shop name', { exact: true }).fill('Local Textile Demo');
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await page.getByRole('heading', { name: 'Try your first sale' }).waitFor();
    const saved = await (await context.request.get('http://127.0.0.1:4174/demo/status')).json();
    assert.equal(saved.profileSaves, 1);
    assert.equal(saved.databaseConfigured, false);
    const count = mutations.length;
    await page.getByLabel('Speak or type your own sale').fill('Sold 6 notebooks for ₹180 UPI');
    await page.getByRole('button', { name: 'Preview my invoice', exact: true }).click();
    await page.getByRole('button', { name: 'Edit sale', exact: true }).waitFor();
    assert((await page.locator('.ob-demo-invoice').innerText()).includes('notebooks'));
    assert((await page.locator('.ob-demo-invoice').innerText()).includes('₹180'));
    await page.getByRole('button', { name: 'Approve Sale', exact: true }).click();
    await page.locator('.ob-demo-card .ob-primary:not([disabled])').waitFor();
    assert.equal(mutations.length, count, 'Practice creates no API mutations');
    await page.getByRole('button', { name: 'Open My Shop', exact: true }).click();
    await page.waitForURL('**/workspace');
    await page.reload();
    await page.locator('.ob-root').waitFor({ state: 'detached' });
    const inventory = await (await context.request.get('http://127.0.0.1:4174/api/v1/dashboard/inventory')).json();
    assert.equal(inventory[0].current_stock, 200, 'Practice did not change demo inventory');
    const candidates = await (await context.request.get('http://127.0.0.1:4174/api/v1/dashboard/candidates')).json();
    assert.deepEqual(candidates, []);
    assert.equal((await (await context.request.get('http://127.0.0.1:4174/demo/status')).json()).profileSaves, 1);
    await page.goto('http://127.0.0.1:4174/demo/reset');
    await page.getByRole('button', { name: 'Get started', exact: true }).waitFor();
    assert.deepEqual(outside, [], 'No external browser requests');
    assert.deepEqual(errors, [], 'No browser runtime errors');
    console.log('PASS local preview: mobile onboarding, simulated sign-in, RAM profile, isolated sample/approval, 200 unchanged shirts, empty ledger/candidates, returning-session refresh, reset, zero external requests.');
    await context.close();
  } finally { await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
