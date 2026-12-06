/* Spec-based browser checks. All API/auth/speech fixtures are isolated from real accounts.
 * NODE_PATH=<directory containing playwright> node tests/onboarding_flow_checks.cjs
 * Defaults to intercepting built files from dashboard/dist without network access.
 * ONBOARDING_PREVIEW_URL optionally targets a running Vite server.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const origin = process.env.ONBOARDING_PREVIEW_URL || 'https://speaksphere.test/dashboard/';
const shots = path.resolve('.impeccable/review');
fs.mkdirSync(shots, { recursive: true });

async function fixture(browser, width, returning = false) {
  const context = await browser.newContext({ viewport: { width, height: width < 1024 ? 844 : 900 }, permissions: ['microphone'], reducedMotion: 'reduce' });
  let session = returning ? { merchant_id: 'fixture-merchant', auth_provider: 'google', preferred_language: 'en', needs_onboarding: false, business_name: 'Returning Textiles', name: 'Ravi', csrf_token: 'csrf' } : null;
  const requests = [];
  let failProfile = false;
  let language = 'en';
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  if (!process.env.ONBOARDING_PREVIEW_URL) await page.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== new URL(origin).origin) return route.abort();
    const relative = url.pathname.startsWith('/dashboard/assets/') ? url.pathname.slice('/dashboard/'.length) : 'index.html';
    const file = path.resolve('dashboard/dist', relative);
    if (!file.startsWith(path.resolve('dashboard/dist') + path.sep)) return route.abort();
    return route.fulfill({ path: file, contentType: file.endsWith('.js') ? 'application/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html' });
  });
  await page.addInitScript(() => {
    window.__spoken = [];
    Object.defineProperty(window, 'speechSynthesis', { value: {
      cancel() {}, speak(u) { window.__spoken.push({ text: u.text, lang: u.lang }); },
    } });
    window.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
    window.SpeechRecognition = class {
      start() { window.__recognition = this; this.onstart?.(); }
      stop() { this.onend?.(); }
    };
    let callback;
    window.google = { accounts: { id: {
      initialize(options) { callback = options.callback; },
      renderButton(container) { const button = document.createElement('button'); button.textContent = 'Continue with Google'; button.onclick = () => callback({ credential: 'fixture' }); container.append(button); },
    } } };
  });
  await page.route('https://accounts.google.com/**', (r) => r.abort());
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request();
    const endpoint = new URL(request.url()).pathname;
    const body = request.method() === 'POST' ? request.postDataJSON() : null;
    requests.push({ endpoint, method: request.method(), body });
    const respond = (data, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
    if (endpoint.endsWith('/config')) return respond({ google_client_id: 'fixture-client', development_login_enabled: true });
    if (endpoint.endsWith('/session')) return respond(session || {}, session ? 200 : 401);
    if (endpoint.endsWith('/onboarding')) {
      if (returning) return respond({ detail: 'Returning session must bypass this endpoint' }, 503);
      if (body) { assert.equal(body.step, 'language'); language = body.value; }
      return respond({ step: session ? 'name' : body ? 'sign_in' : 'language', preferred_language: language, csrf_token: 'csrf', session });
    }
    if (endpoint.endsWith('/google')) {
      session = { needs_onboarding: true, name: 'Ravi', preferred_language: language, auth_provider: 'google', csrf_token: 'csrf' };
      return respond(session);
    }
    if (endpoint.endsWith('/onboard')) {
      assert.equal(request.headers()['x-csrf-token'], 'csrf');
      if (failProfile) { failProfile = false; return respond({ detail: 'Please retry saving your shop' }, 503); }
      assert.equal(body.name, 'Ravi'); assert.equal(body.business_name, 'Sri Lakshmi Textiles');
      assert.equal(body.phone_number, null); assert.equal(body.preferred_language, language);
      session = { ...session, ...body, merchant_id: 'fixture-merchant', needs_onboarding: false };
      return respond(session);
    }
    if (endpoint.endsWith('/summary')) return respond({});
    return respond([]);
  });
  await page.goto(origin);
  const capture = async (name) => { await page.screenshot({ path: path.join(shots, name + '.png'), fullPage: true }); };
  const noOverflow = async () => assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `No horizontal overflow at ${width}`);
  return { context, page, requests, errors, capture, noOverflow, failNextProfile: () => { failProfile = true; } };
}

(async () => {
  const { parsePracticeSale } = await import(pathToFileURL(path.resolve('dashboard/src/components/onboarding/flowCopy.js')));
  const { flowCopy } = await import(pathToFileURL(path.resolve('dashboard/src/components/onboarding/flowCopy.js')));
  const { copyFor } = await import(pathToFileURL(path.resolve('dashboard/src/components/auth/onboardingCopy.js')));
  assert.equal(parsePracticeSale('Sold 2 cotton shirts for 500 cash').total, 500);
  assert.equal(parsePracticeSale('రెండు కాటన్ షర్టులు ఐదు వందల రూపాయలకు నగదుగా అమ్మాను').total, 500);
  assert.equal(parsePracticeSale('दो कॉटन शर्ट पाँच सौ रुपये नकद में बेचीं').quantity, 2);
  assert.deepEqual(parsePracticeSale('Sold 3 linen kurtas for ₹900 UPI'), { itemName: 'linen kurtas', quantity: 3, total: 900, payment: 'UPI' });
  assert.deepEqual(parsePracticeSale('Sold four Blue Pens at ₹20 each cash'), { itemName: 'Blue Pens', quantity: 4, total: 80, payment: 'Cash' });
  for (const invalid of ['hello', 'Sold shoes for 900', 'Sold 0 shirts for 500 cash', 'Sold -2 shirts for 500 cash', 'Sold 2 shirts and 3 pants for 500 cash', 'Sold 2 shirts for 500 cash and 200 UPI']) assert.equal(parsePracticeSale(invalid), null);
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  try {
    const autoplay = await fixture(browser, 390);
    await autoplay.page.getByRole('button', { name: 'Get started', exact: true }).waitFor();
    await autoplay.page.waitForFunction(() => document.querySelector('[aria-label="Welcome slide 2"]').getAttribute('aria-current') === 'step', { timeout: 8000 });
    assert.equal(await autoplay.page.getByRole('button', { name: /(?:Play|Pause) welcome carousel/ }).count(), 0);
    await autoplay.page.locator('.ob-slides').hover();
    const pausedSlide = await autoplay.page.locator('.ob-pagination [aria-current]').getAttribute('aria-label');
    await autoplay.page.waitForTimeout(5200);
    assert.equal(await autoplay.page.locator('.ob-pagination [aria-current]').getAttribute('aria-label'), pausedSlide);
    await autoplay.context.close();
    console.log('PASS automatic welcome advance, hover pause, no playback buttons');
    for (const width of [1280, 390]) {
      const f = await fixture(browser, width);
      const { page } = f;
      await page.getByRole('button', { name: 'Get started', exact: true }).waitFor();
      await f.capture(width < 1024 ? 'mobile-welcome' : 'desktop-welcome');
      if (width < 1024) {
        await page.getByRole('button', { name: 'Get started', exact: true }).waitFor();
        await f.capture('mobile-welcome');
        await page.locator('.ob-slides').evaluate((element) => {
          element.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [new Touch({ identifier: 1, target: element, clientX: 320 })] }));
          element.dispatchEvent(new TouchEvent('touchend', { bubbles: true, changedTouches: [new Touch({ identifier: 1, target: element, clientX: 60 })] }));
        });
        assert.equal(await page.getByRole('button', { name: 'Welcome slide 2' }).getAttribute('aria-current'), 'step');
        await page.getByRole('button', { name: 'Welcome slide 3' }).click();
        await f.capture('mobile-welcome-stock');
        await f.noOverflow();
        await page.getByRole('button', { name: 'Get started', exact: true }).click();
      } else await page.getByRole('button', { name: 'Get started', exact: true }).click();
      await page.getByRole('heading', { name: 'Which language would you like to use?' }).waitFor();
      for (const [label, lang] of [['తెలుగు', 'te'], ['हिन्दी', 'hi'], ['English', 'en']]) {
        await page.getByRole('button', { name: label, exact: true }).click();
        assert.equal(await page.locator('html').getAttribute('lang'), lang);
        assert((await page.evaluate(() => window.__spoken)).some((s) => s.lang === lang + '-IN'));
      }
      await page.getByRole('button', { name: 'Mute voice', exact: true }).click();
      const spoken = await page.evaluate(() => window.__spoken.length);
      await page.getByRole('button', { name: 'English', exact: true }).click();
      assert.equal(await page.evaluate(() => window.__spoken.length), spoken);
      await page.getByRole('button', { name: 'Turn voice on', exact: true }).click();
      await f.capture(width < 1024 ? 'mobile-language' : 'desktop');
      await f.noOverflow();
      await page.getByRole('button', { name: 'Continue', exact: true }).click();
      await page.getByRole('button', { name: 'Try Judge Demo Sandbox', exact: true }).waitFor();
      await f.capture(width < 1024 ? 'mobile-auth' : 'desktop-auth');
      await page.getByRole('button', { name: 'Try Judge Demo Sandbox', exact: true }).click();
      await page.getByLabel('Password', { exact: true }).waitFor();
      if (width >= 1024) {
        await page.setViewportSize({ width, height: 600 });
        await page.waitForFunction(() => document.querySelector('.ob-root').getBoundingClientRect().height <= innerHeight + 1);
        const judgeFit = await page.evaluate(() => ({ page: document.documentElement.scrollHeight, root: document.querySelector('.ob-root').getBoundingClientRect().height, viewport: innerHeight }));
        assert(judgeFit.page <= judgeFit.viewport + 1, `Expanded judge form keeps the page within one viewport: ${JSON.stringify(judgeFit)}`);
        for (const label of ['Username', 'Password']) {
          const rect = await page.getByLabel(label, { exact: true }).boundingBox();
          assert(rect.y >= 0 && rect.y + rect.height <= 600, `Judge ${label} visible on short desktop`);
        }
        const submit = await page.locator('.ob-login button[type="submit"]').boundingBox();
        assert(submit.y + submit.height <= 600, 'Judge submit visible without scrolling');
        await page.setViewportSize({ width, height: 900 });
      }
      await f.capture(width < 1024 ? 'mobile-judge' : 'desktop-judge');
      await f.noOverflow();
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();
      await page.getByRole('button', { name: 'Continue with Google', exact: true }).click();
      await page.getByRole('heading', { name: 'Test your microphone' }).waitFor();
      assert.equal(await page.getByRole('button', { name: 'Enable microphone', exact: true }).evaluate((e) => getComputedStyle(e).backgroundColor), 'rgb(23, 100, 95)');
      await page.getByRole('button', { name: 'Enable microphone', exact: true }).click();
      await page.getByRole('button', { name: 'Mute microphone', exact: true }).waitFor();
      assert.equal(await page.locator('.ob-bar-track').count(), 12);
      await page.getByLabel('Change microphone', { exact: true }).selectOption({ index: 0 });
      await page.getByRole('button', { name: 'Mute microphone', exact: true }).click();
      assert(await page.getByRole('button', { name: 'Yes, it works', exact: true }).isDisabled());
      await page.getByRole('button', { name: 'Unmute microphone', exact: true }).click();
      assert.equal(await page.getByRole('button', { name: 'Yes, it works', exact: true }).evaluate((e) => getComputedStyle(e).backgroundColor), 'rgb(255, 104, 69)');
      await f.capture(width < 1024 ? 'mobile-mic' : 'desktop-mic');
      await f.noOverflow();
      await page.getByRole('button', { name: 'Yes, it works', exact: true }).click();
      await page.getByRole('heading', { name: 'What is your business called?' }).waitFor();
      await page.locator(width < 1024 ? '.ob-mobile-nav .ob-back' : '.ob-desktop-back .ob-back').click();
      await page.getByRole('heading', { name: 'Test your microphone' }).waitFor();
      assert(await page.getByRole('button', { name: 'Yes, it works', exact: true }).isDisabled(), 'Reentry must not claim a stopped microphone is active');
      await page.getByRole('button', { name: 'Enable microphone', exact: true }).click();
      await page.getByRole('button', { name: 'Mute microphone', exact: true }).waitFor();
      await page.getByRole('button', { name: 'Yes, it works', exact: true }).click();
      await page.getByLabel('Shop name', { exact: true }).fill('Sri Lakshmi');
      assert((await page.getByTestId('invoice-business-name').first().innerText()).includes('Sri Lakshmi'));
      await page.getByRole('button', { name: 'Speak answer', exact: true }).click();
      await page.evaluate(() => window.__recognition.onresult({ results: [Object.assign([{ transcript: 'Sri Lakshmi Textiles' }], { isFinal: false })] }));
      await page.waitForFunction(() => document.querySelector('#business-name').value === 'Sri Lakshmi Textiles');
      assert.equal(await page.getByLabel('Shop name', { exact: true }).inputValue(), 'Sri Lakshmi Textiles');
      await page.getByLabel('Your name', { exact: true }).fill('Ravi');
      await f.capture(width < 1024 ? 'mobile-setup' : 'desktop-setup');
      if (width < 1024) {
        await page.getByLabel('Phone number (optional)', { exact: true }).scrollIntoViewIfNeeded();
        const phone = await page.getByLabel('Phone number (optional)', { exact: true }).boundingBox();
        const footer = await page.locator('#shop-setup .ob-bottom-actions').boundingBox();
        assert(phone.y + phone.height <= footer.y, 'Phone field can scroll completely above sticky CTA');
      }
      await f.noOverflow();
      f.failNextProfile();
      await page.getByRole('button', { name: 'Continue', exact: true }).click();
      await page.getByRole('alert').filter({ hasText: 'Please retry' }).waitFor();
      assert.equal(await page.locator('[data-step]').getAttribute('data-step'), 'SHOP_SETUP');
      await page.getByRole('button', { name: 'Continue', exact: true }).click();
      await page.getByRole('heading', { name: 'Try your first sale' }).waitFor();
      assert(!f.requests.some((r) => r.endpoint.includes('/dashboard/')), 'No dashboard polling before or during practice');
      await f.capture(width < 1024 ? 'mobile-practice' : 'desktop-practice');
      // Live speech is local too, including partial transcripts.
      await page.getByRole('button', { name: 'Speak the sample sale', exact: true }).click();
      await page.evaluate(() => window.__recognition.onresult({ results: [Object.assign([{ transcript: 'Sold 3 linen kurtas for 900 UPI' }], { isFinal: true })] }));
      await page.getByRole('button', { name: 'Approve Sale', exact: true }).waitFor({ state: 'visible' });
      await page.getByRole('button', { name: 'Edit sale', exact: true }).waitFor();
      assert((await page.locator('.ob-demo-invoice').innerText()).includes('linen kurtas'));
      assert((await page.locator('.ob-demo-invoice').innerText()).includes('₹900'));
      await page.getByRole('button', { name: 'Edit sale', exact: true }).click();
      await page.getByLabel('Speak or type your own sale').fill('Sold 4 notebooks for ₹320 cash');
      await page.getByRole('button', { name: 'Preview my invoice', exact: true }).click();
      await page.getByRole('button', { name: 'Edit sale', exact: true }).waitFor();
      assert((await page.locator('.ob-demo-invoice').innerText()).includes('notebooks'));
      assert((await page.locator('.ob-demo-invoice').innerText()).includes('₹320'));
      assert(await page.getByRole('button', { name: 'Approve Sale', exact: true }).isEnabled());
      const beforeApproval = f.requests.length;
      await page.getByRole('button', { name: 'Approve Sale', exact: true }).click();
      await page.getByRole('status').filter({ hasText: 'Well done!' }).waitFor();
      const next = page.getByRole('button', { name: width < 1024 ? 'Open My Shop' : 'See my shop', exact: true });
      await next.waitFor();
      await page.waitForFunction(() => !document.querySelector('.ob-demo-card .ob-primary').disabled);
      assert.equal(f.requests.length, beforeApproval, 'Approval has zero network requests');
      await f.capture(width < 1024 ? 'mobile' : 'desktop-practice-approved');
      await f.noOverflow();
      await next.click();
      if (width >= 1024) {
        await page.getByRole('heading', { name: 'Your shop is ready to bill by voice' }).waitFor();
        await f.capture('desktop-ready');
        await page.getByRole('button', { name: 'Open My Shop', exact: true }).click();
      }
      await page.waitForURL('**/workspace');
      assert.deepEqual(f.errors, []);
      await f.context.close();
      console.log(`PASS ${width}px: carousel/layout, language/audio prompts, real mic/device/mute, live preview, persistence retry, speech practice, celebration, zero sandbox requests, workspace route`);
    }
    const f = await fixture(browser, 1280, true);
    await f.page.waitForURL('**/workspace');
    await f.page.locator('[data-step]').waitFor({ state: 'detached' });
    assert(!f.requests.some((r) => r.endpoint.endsWith('/onboarding')));
    assert.deepEqual(f.errors, []);
    await f.context.close();
    console.log('PASS returning active session: workspace directly, independent of onboarding endpoint');

    const skip = await fixture(browser, 390);
    await skip.page.getByRole('button', { name: 'Get started', exact: true }).click();
    await skip.page.getByRole('button', { name: 'Continue', exact: true }).click();
    await skip.page.getByRole('button', { name: 'Continue with Google', exact: true }).click();
    await skip.page.evaluate(() => { navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('Denied', 'NotAllowedError')); });
    await skip.page.getByRole('button', { name: 'Enable microphone', exact: true }).click();
    await skip.page.getByRole('status').filter({ hasText: 'Microphone access is blocked' }).waitFor();
    await skip.page.getByRole('button', { name: 'Skip mic', exact: true }).click();
    await skip.page.getByLabel('Shop name', { exact: true }).fill('Sri Lakshmi Textiles');
    await skip.page.getByRole('button', { name: 'Continue', exact: true }).click();
    await skip.page.getByRole('button', { name: /Tap to try the sample/ }).click();
    assert(await skip.page.getByRole('button', { name: 'Approve Sale', exact: true }).isEnabled());
    await skip.page.getByRole('button', { name: 'Skip', exact: true }).click();
    await skip.page.waitForURL('**/workspace');
    await skip.context.close();
    console.log('PASS denied mic fallback, one-tap sample, visible Skip to workspace');
    for (const language of ['te', 'hi']) {
      const f = await fixture(browser, 390);
      const c = flowCopy[language];
      const copy = copyFor(language);
      await f.page.getByRole('button', { name: 'Get started', exact: true }).click();
      await f.page.getByRole('button', { name: copy.label, exact: true }).click();
      await f.page.getByRole('button', { name: c.continue, exact: true }).click();
      await f.page.getByRole('button', { name: 'Continue with Google', exact: true }).click();
      await f.page.getByRole('button', { name: c.skipMic, exact: true }).click();
      await f.page.getByLabel(c.shop, { exact: true }).fill('Sri Lakshmi Textiles');
      await f.capture(`mobile-setup-${language}`);
      await f.noOverflow();
      await f.page.getByRole('button', { name: c.continue, exact: true }).click();
      await f.page.getByRole('button', { name: new RegExp(c.sampleLabel) }).click();
      await f.page.getByRole('button', { name: c.approve, exact: true }).click();
      await f.page.getByRole('status').filter({ hasText: c.wellDone }).waitFor();
      await f.page.waitForFunction(() => !document.querySelector('.ob-demo-card .ob-primary').disabled);
      await f.capture(`mobile-approved-${language}`);
      await f.noOverflow();
      for (const size of [320, 1024, 1440]) {
        await f.page.setViewportSize({ width: size, height: 900 });
        assert(await f.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `No localized overflow at ${size}`);
      }
      await f.context.close();
      console.log(`PASS ${language}: localized setup/receipt/celebration, no overflow at 320/390/1024/1440`);
    }
  } finally { await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
