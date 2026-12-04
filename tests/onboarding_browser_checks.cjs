/* Run against a built Vite preview with Playwright available in NODE_PATH.
 * ONBOARDING_PREVIEW_URL=http://127.0.0.1:4174/dashboard/ node tests/onboarding_browser_checks.cjs
 * API, Google and speech are controlled browser fixtures; no live account is used.
 */
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { pathToFileURL } = require('node:url');
const path = require('node:path');

(async () => {
  const { onboardingCopy } = await import(pathToFileURL(path.resolve('dashboard/src/components/auth/onboardingCopy.js')));
  const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || 'chrome', headless: true });
  try {
    for (const language of ['te', 'hi', 'ta', 'en']) {
      const context = await browser.newContext({ viewport: { width: 320, height: 800 } });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      const copy = onboardingCopy[language];
      let session = null;
      let progress = { step: 'language', preferred_language: 'en', script_preference: 'Latin',
        name: '', business_name: '', phone_number: '', csrf_token: 'test-csrf', session: null };
      const requests = [];
      await page.addInitScript(({ noVoices }) => {
        window.__spoken = [];
        window.__cancelled = 0;
        Object.defineProperty(window, 'speechSynthesis', { value: {
          cancel() { window.__cancelled++; },
          getVoices: () => noVoices ? [] : ['en-IN', 'hi-IN', 'te-IN', 'ta-IN'].map((lang) => ({ lang })),
          speak(utterance) { window.__spoken.push({ text: utterance.text, lang: utterance.lang }); utterance.onstart?.(); },
          addEventListener() {}, removeEventListener() {},
        } });
        Object.defineProperty(window, 'SpeechSynthesisUtterance', { value: class { constructor(text) { this.text = text; } } });
        let callback;
        window.google = { accounts: { id: {
          initialize(options) { callback = options.callback; },
          renderButton(container) {
            const button = document.createElement('button');
            button.textContent = 'Test Google';
            button.onclick = () => callback({ credential: 'test-token' });
            container.append(button);
          },
        } } };
      }, { noVoices: language === 'ta' });
      await page.route('https://accounts.google.com/**', (route) => route.abort());
      await page.route('**/api/v1/**', async (route) => {
        const url = new URL(route.request().url());
        const endpoint = url.pathname.split('/').at(-1);
        const respond = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
        if (endpoint === 'config') return respond({ google_client_id: 'fixture-client', development_login_enabled: false });
        if (endpoint === 'session') return respond(session || {}, session ? 200 : 401);
        if (endpoint === 'google') {
          session = { merchant_id: '', csrf_token: 'test-csrf', auth_provider: 'google', needs_onboarding: true,
            preferred_language: language, name: 'Google Owner', email: 'owner@example.com' };
          progress.step = 'name';
          return respond(session);
        }
        if (endpoint === 'onboarding') {
          if (route.request().method() === 'POST') {
            const body = route.request().postDataJSON();
            assert.deepEqual(Object.keys(body).sort(), ['step', 'value']);
            assert.equal(route.request().headers()['x-csrf-token'], 'test-csrf');
            requests.push(body);
            if (body.step === 'language') { progress.preferred_language = body.value; progress.step = 'sign_in'; }
            if (body.step === 'name') { progress.name = body.value; progress.step = 'business_name'; }
            if (body.step === 'business_name') { progress.business_name = body.value; progress.step = 'phone_number'; }
            if (body.step === 'phone_number') {
              if (body.value === 'bad') return respond({ detail: 'Invalid phone' }, 422);
              session = { ...session, merchant_id: 'fixture-merchant', name: progress.name,
                business_name: progress.business_name, needs_onboarding: false };
              progress.step = 'complete'; progress.session = session;
            }
          }
          return respond(progress);
        }
        return respond(endpoint === 'summary' ? {} : []);
      });
      await page.goto(process.env.ONBOARDING_PREVIEW_URL || 'http://127.0.0.1:4174/dashboard/');
      await page.getByRole('button', { name: copy.label, exact: true }).waitFor();
      assert.equal(await page.locator('input').count(), 0, 'Language must be the only question');
      await page.getByRole('button', { name: copy.label, exact: true }).click();
      await page.getByRole('heading', { name: copy.sign_in, exact: true }).waitFor();
      assert.equal(await page.locator('html').getAttribute('lang'), language);
      await page.getByRole('button', { name: 'Test Google', exact: true }).click();
      await page.getByRole('heading', { name: copy.name, exact: true }).waitFor();
      assert.equal(await page.locator('input').count(), 1);
      await page.locator('#onboarding-answer').fill('Ravi');
      await page.getByRole('button', { name: copy.next, exact: true }).click();
      await page.getByRole('heading', { name: copy.business_name, exact: true }).waitFor();
      await page.reload();
      await page.getByRole('heading', { name: copy.business_name, exact: true }).waitFor();
      assert.equal(await page.locator('input').count(), 1, 'Reload must resume a single question');
      await page.getByRole('button', { name: copy.back, exact: true }).click();
      await page.getByRole('heading', { name: copy.name, exact: true }).waitFor();
      assert.equal(await page.locator('#onboarding-answer').inputValue(), 'Ravi');
      await page.getByRole('button', { name: copy.next, exact: true }).click();
      await page.getByRole('heading', { name: copy.business_name, exact: true }).waitFor();
      await page.locator('#onboarding-answer').fill('Ravi Textiles');
      await page.getByRole('button', { name: copy.next, exact: true }).click();
      await page.getByRole('heading', { name: copy.phone_number, exact: true }).waitFor();
      await page.locator('#onboarding-answer').fill('bad');
      await page.getByRole('button', { name: copy.finish, exact: true }).click();
      await page.getByRole('alert').filter({ hasText: copy.phoneError }).waitFor();
      assert.equal(progress.step, 'phone_number');
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'No horizontal overflow at 320px');
      if (language === 'ta') {
        await page.getByRole('status').filter({ hasText: copy.speechUnavailable }).waitFor();
      } else {
        await page.getByRole('button', { name: copy.listen, exact: true }).click();
        assert((await page.evaluate(() => window.__spoken)).some((r) => r.lang === copy.locale && r.text.includes(copy.phone_number)));
        await page.getByRole('button', { name: copy.mute, exact: true }).click();
        const count = await page.evaluate(() => window.__spoken.length);
        await page.getByRole('button', { name: copy.listen, exact: true }).click();
        assert.equal(await page.evaluate(() => window.__spoken.length), count, 'Mute must suppress speech');
      }
      if (process.env.ONBOARDING_SCREENSHOT && language === 'te') {
        await page.screenshot({ path: process.env.ONBOARDING_SCREENSHOT, fullPage: true });
      }
      await page.setViewportSize({ width: 1440, height: 900 });
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      await page.getByRole('button', { name: copy.skip, exact: true }).click();
      await page.getByRole('heading', { name: copy.phone_number, exact: true }).waitFor({ state: 'detached' });
      assert.equal(progress.step, 'complete');
      assert.deepEqual(errors, [], 'No browser runtime errors');
      assert(requests.every((r) => !['script_preference', 'preferred_language'].includes(r.step)));
      await context.close();
      console.log(`PASS ${language}: one question, localized prompts, resume/back, validation/skip, speech, 320/1440 layouts`);
    }
  } finally { await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
