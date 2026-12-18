// Runs entirely against localhost. The guest account, clipboard and network
// here are browser fixtures. Never consume the production allowance in CI.
import assert from 'node:assert/strict';
import { chromium, firefox, webkit } from 'playwright';
import { preview } from '../tools/preview.mjs';

const { server, origin } = await preview();
const errors = [];

async function exercise(engine) {
  const browser = await engine.launch();
  try {
    const page = await browser.newPage({
      timezoneId: 'America/Indiana/Indianapolis', locale: 'en-US',
      viewport: { width: 1280, height: 760 }
    });
    page.setDefaultTimeout(5000);
    page.on('pageerror', e => errors.push(e.message));
    await page.clock.setFixedTime(new Date('2026-12-14T19:00:00Z'));
    await page.addInitScript(() => {
      window.written = [];
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: async text => {
          if (window.denyCopy) throw Error('blocked');
          window.written.push(text);
        } }
      });
    });
    let response = { status: 'success', value: {
      status: 'resolved', epoch: 1806249600, validation: { passed: true }, suggestedFormatIndex: 1
    } };
    const calls = [];
    let release;
    let held;
    await page.route('**/*', async route => {
      const request = route.request();
      if (request.url().startsWith(origin + '/')) return route.continue();
      if (!request.url().startsWith('https://small-fly-637.convex.cloud/api/')) {
        errors.push('unexpected request ' + request.url());
        return route.abort();
      }
      const headers = { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'content-type' };
      if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      const payload = request.postDataJSON();
      calls.push(payload);
      if (payload.path === 'limits:guestFallbackEnabled') {
        return route.fulfill({ headers, json: { status: 'success', value: true } });
      }
      assert.equal(payload.path, 'temporal:parse');
      if (held) await held;
      return route.fulfill({ headers, json: response });
    });

    await page.goto(origin);
    const input = page.locator('#when');
    const code = page.locator('#code');
    const toast = page.locator('#copy-status.toast');
    const formatList = page.locator('#formats');
    const selected = () => page.locator('#formats [aria-selected=true]').getAttribute('data-code');
    const state = () => page.locator('#generator').getAttribute('data-state');
    const ready = mode => page.locator('#generator[data-state="' + mode + '"]').waitFor();
    const faces = page.locator('.city time');
    const preference = page.locator('#cloud');
    const focused = () => input.evaluate(el => el === document.activeElement);
    await ready('empty');
    assert.equal(await focused(), true);
    assert.equal(await input.inputValue(), '');
    assert.equal(await input.getAttribute('placeholder'), 'Tomorrow at 7pm');
    assert.equal(await code.inputValue(), '');
    assert.equal(await formatList.isVisible(), false);
    await page.keyboard.press('Enter');
    assert.deepEqual(await page.evaluate(() => window.written), []);
    assert.equal(calls.length, 0);
    assert.deepEqual(await faces.evaluateAll(times => times.map(t => t.dateTime)),
      ['2026-12-14T19:00:00.000Z', '2026-12-14T19:00:00.000Z']);
    await page.keyboard.type('5pm');
    assert.equal(await input.inputValue(), '5pm');
    assert.equal(await code.inputValue(), '<t:1797285600:f>');
    await input.fill('Tomorrow at 7pm');
    assert.equal(await code.inputValue(), '<t:1797379200:f>');
    assert.equal(await preference.isChecked(), true);
    assert.deepEqual(await faces.locator('b').allTextContents().then(labels => labels.map(s => s.replace(/\s/g, ' '))), ['4:00 PM', '9:00 AM']);
    assert.deepEqual(await faces.locator('span').allTextContents(), ['Tue, Dec 15', 'Wed, Dec 16']);
    assert.equal(await page.locator('.city .hour').first().getAttribute('transform'), 'rotate(120 64 64)');
    assert.equal(await page.locator('.city .hour').last().getAttribute('transform'), 'rotate(270 64 64)');
    assert.equal(await page.locator('#result img, #result .author').count(), 0);
    await page.keyboard.press('Escape');
    assert.equal(await focused(), true);
    assert.equal(await input.inputValue(), '');
    await page.keyboard.type('5pm');
    assert.equal(await code.inputValue(), '<t:1797285600:f>');
    await input.press('ArrowDown');
    assert.equal(await selected(), 'R');
    assert.equal(await page.locator('#formats button').count(), 9);
    await input.press('Enter');
    assert.equal(await page.evaluate(() => window.written.at(-1)), '<t:1797285600:R>');
    assert.match(await toast.innerText(), /Copied/);
    await input.press('Escape');
    assert.equal(await state(), 'empty');
    assert.equal(await code.inputValue(), '');
    await page.getByRole('button', { name: 'In 30 minutes' }).click();
    assert.equal(await code.inputValue(), '<t:1797276600:R>');
    assert.equal(await toast.count(), 0);
    await page.locator('#formats [data-code=F]').click();
    assert.equal(await page.evaluate(() => window.written.at(-1)), '<t:1797276600:F>');
    assert.match(await toast.innerText(), /Copied/);
    assert.equal(await focused(), true);
    await page.locator('#formats [data-code=F]').press('ArrowUp');
    assert.equal(await selected(), 'D');
    assert.equal(await page.evaluate(() => window.written.at(-1)), '<t:1797276600:F>');
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => window.written.at(-1)), '<t:1797276600:D>');
    await page.keyboard.press('ArrowDown');
    assert.equal(await page.evaluate(() => document.activeElement.dataset.code), 'F');

    await page.evaluate(() => { window.denyCopy = true; });
    await page.locator('#formats [data-code=F]').click();
    assert.equal(await code.evaluate(el => el.selectionEnd - el.selectionStart), (await code.inputValue()).length);
    assert.equal(await page.locator('.copy-help').isVisible(), true);
    await page.evaluate(() => { window.denyCopy = false; });

    await input.fill('5:30 UTC');
    await ready('choose');
    await input.press('Enter');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    assert.equal(await code.inputValue(), '<t:1797269400:f>');
    await input.fill('Friday at 8pm Pacific');
    assert.equal(await code.inputValue(), '<t:1797652800:f>');
    await input.fill('8pm IST');
    assert.equal(await state(), 'choose');
    await page.getByRole('button', { name: 'India Standard Time' }).click();
    assert.equal(await code.inputValue(), '<t:1797345000:f>');

    await page.locator('#calendar').click();
    await page.locator('#day').fill('2027-03-14');
    await page.locator('#hour').fill('02:30');
    assert.equal(await state(), 'invalid');
    assert.match(await page.locator('#status').innerText(), /clocks move forward/);
    await page.locator('#day').fill('2027-11-07');
    await page.locator('#hour').fill('01:30');
    await page.getByRole('button', { name: 'UTC-05:00' }).click();
    assert.equal(await code.inputValue(), '<t:1825569000:f>');
    await page.locator('#use-text').click();

    await input.fill('easter');
    await ready('resolved');
    assert.equal(await code.inputValue(), '<t:1806249600:D>');
    assert.match(await page.locator('#zone-info').innerText(), /United States calendar/);
    await input.fill('');
    await input.fill('easter');
    assert.equal(await code.inputValue(), '<t:1806249600:D>');
    assert.equal(calls.length, 0);

    // End the pause with edits, a clear, and a calendar switch. No partial
    // expression from those edits should reach the relay.
    await input.fill('the Sunday');
    await input.fill('the Sunday after');
    await input.fill('');
    await input.fill('unfinished');
    await page.locator('#calendar').click();
    await ready('resolved');
    await page.locator('#use-text').click();
    await input.fill('5pm');
    // Firefox's fill() commits its own IME session. Send a composition
    // update explicitly so it stays unfinished across the pause.
    await input.evaluate(el => {
      el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      el.value = 'in composition';
      el.dispatchEvent(new InputEvent('input', { bubbles: true, isComposing: true }));
    });
    await page.waitForTimeout(750); // longer than the cloud debounce
    assert.equal(calls.length, 0);
    await input.evaluate(el => {
      el.value = '5pm';
      el.dispatchEvent(new CompositionEvent('compositionend', { data: '5pm', bubbles: true }));
    });
    await ready('resolved');
    assert.equal(await page.evaluate(() => localStorage.length), 0);
    await preference.uncheck();
    await input.fill('a local draft');
    await ready('invalid');
    await page.reload();
    await ready('empty');
    assert.equal(await focused(), true);
    assert.equal(await preference.isChecked(), false);
    await input.fill('a local draft');
    await page.waitForTimeout(750);
    assert.equal(calls.length, 0);
    await input.fill('');
    await preference.check();

    // No button, submission or focus change is required for cloud parsing.
    await input.fill('the Sunday after March 25, 2027');
    await ready('cloud');
    assert.equal(await faces.first().isVisible(), false);
    assert.equal(await page.locator('#retry').isVisible(), false);
    assert.equal(await code.inputValue(), '');
    assert.equal(calls.length, 0);
    await input.blur();
    await ready('resolved'); // automatic after the pause
    assert.equal(await input.evaluate(el => document.activeElement === el), false);
    assert.equal(await code.inputValue(), '<t:1806249600:D>');
    assert.equal(calls.length, 2);
    assert.equal(calls[1].args.text, 'the Sunday after March 25, 2027');
    assert.match(calls[1].args.installId, /^[0-9a-f-]{36}$/);
    assert.equal(calls[0].args.text, undefined);

    held = new Promise(resolve => { release = resolve; });
    const request = page.waitForRequest(r => r.url().endsWith('/api/action') && r.method() === 'POST');
    await input.fill('a complex time');
    await request;
    await ready('pending');
    await input.press('Enter');
    await input.fill('5pm');
    release();
    held = null;
    await ready('resolved');
    await page.waitForLoadState('networkidle');
    assert.equal(calls.length, 4);
    assert.equal(calls[1].args.installId, calls[3].args.installId);
    assert.equal(await code.inputValue(), '<t:1797285600:f>');
    response = { status: 'success', value: { status: 'resolved', epoch: 0, validation: { passed: false } } };
    await input.fill('unverified');
    await input.press('Enter');
    assert.equal(await state(), 'cloud', 'Enter must not send a draft early');
    await ready('invalid');
    assert.equal(await code.inputValue(), '');
    assert.equal(await formatList.isVisible(), false);

    response = { status: 'error', errorData: { code: 'parse_timeout' } };
    await input.fill('last week');
    await input.press('Enter');
    await page.getByText(/took too long/).waitFor();
    assert.equal(await page.locator('#retry').isVisible(), true);
    const attempted = calls.length;
    await page.waitForTimeout(750);
    assert.equal(calls.length, attempted, 'a timeout cannot cause an automatic retry');
    assert.equal(await code.inputValue(), '');
    response = { status: 'error', errorData: { code: 'rate_limited' } };
    await page.locator('#retry').click();
    await ready('invalid');
    assert.match(await page.locator('#status').innerText(), /limit/);
    await input.fill('5pm');
    assert.equal(await state(), 'resolved');
    for (const width of [320, 390, 645, 768, 1024, 1280, 1600]) {
      await page.setViewportSize({ width, height: 840 });
      // A preceding picker action can leave the page scrolled after resizing.
      // Start visible so that focus scrolling doesn't masquerade as a layout shift.
      await page.evaluate(() => window.scrollTo(0, 0));
      const top = (await input.boundingBox()).y;
      assert.ok(top > 0, 'Input is offscreen before typing at ' + width);
      await input.fill('');
      assert.ok(Math.abs((await input.boundingBox()).y - top) < 1, 'Input moved when cleared at ' + width);
      await input.fill('5pm x');
      assert.ok(Math.abs((await input.boundingBox()).y - top) < 1, 'Input moved when waiting at ' + width);
      await input.fill('Friday at 8pm Pacific');
      assert.ok(Math.abs((await input.boundingBox()).y - top) < 1, 'Input moved at ' + width);
      await input.fill('5pm');
      await page.locator('#formats [data-code=F]').click();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, String(width));
      const bounds = await page.locator('#formats [data-code=F]').boundingBox();
      assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width);
    }
    await page.locator('.how-link').click();
    assert.equal(new URL(page.url()).hash, '#how-it-works');
    // Wait for the fragment scroll and lazy image before navigating away.
    await page.waitForFunction(() => document.getElementById('how-it-works').getBoundingClientRect().top < innerHeight);
    await page.locator('figure img').evaluate(image => image.decode());
    await page.reload();
    await ready('empty');
    await page.waitForFunction(() => document.getElementById('how-it-works').getBoundingClientRect().top < innerHeight);
    assert.equal(await focused(), false, 'Opening the guide should keep focus out of the converter');
    const policy = page.getByRole('link', { name: 'Privacy policy', exact: true });
    await policy.scrollIntoViewIfNeeded();
    await policy.click();
    await page.waitForURL(origin + '/privacy.html');
    await page.locator('#browser').waitFor();
    await page.getByRole('link', { name: 'Terms of service' }).click();
    await page.getByRole('link', { name: 'Make a timestamp' }).click();
    await ready('empty');
    assert.equal(await focused(), true);
    await page.getByRole('link', { name: 'Calendar credits', exact: true }).click();
    await page.waitForURL(origin + '/lib/holiday-license.txt');
    assert.match(await page.locator('body').innerText(), /CC BY-SA 3\.0/);
    assert.deepEqual(errors, []);
    console.log(engine.name() + ' passed · keyboard, clipboard, clocks, DST, automatic parsing, privacy, mobile, links');
  } finally {
    await browser.close();
  }
}

try {
  for (const engine of [chromium, firefox, webkit]) await exercise(engine);
} finally {
  server.close();
}
