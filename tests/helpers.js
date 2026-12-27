// Shared helpers for the browser tests (reliability.js, long-sermon.js). Each test opens the real
// app in its own browser context with the fake recognizer (fake-recognizer.js) in place of Chrome's.
const path = require('path');
const FAKE = require('./fake-recognizer.js');

const APP = 'file://' + path.resolve(__dirname, '../speech-scroll-app.html');
const STORE_KEY = 'speechScroll.v2';
const TEXT_KEY = 'speechScroll.text.';

// PASS/FAIL lines like features.js, plus known issues: check(name, ok, detail, 'why it fails today')
// lists a failure as KNOWN without failing the run, and says when it starts passing.
const counts = { failed: 0, known: 0, fixed: 0 };
function check(name, ok, detail = '', knownIssue = '') {
  const extra = detail ? `  (${detail})` : '';
  if (knownIssue && ok) {
    counts.fixed++;
    console.log(`FIXED?  ${name}  (marked as a known issue but passes now: remove the marker)${extra}`);
  } else if (knownIssue) {
    counts.known++;
    console.log(`KNOWN  ${name}  [${knownIssue}]${extra}`);
  } else {
    if (!ok) counts.failed++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra}`);
  }
  return ok;
}
function finish() {
  const parts = [counts.failed ? `${counts.failed} failing` : 'all passed'];
  if (counts.known) parts.push(`${counts.known} known issues`);
  if (counts.fixed) parts.push(`${counts.fixed} known issues now passing`);
  console.log(parts.join(', '));
  return counts.failed ? 1 : 0;
}

// Opens the app. Saved data is seeded only on the first load of the tab, so reload tests see what
// the app itself saved. store: the whole saved index; text: an older single-text save (becomes the
// first sermon); raw: exact localStorage entries; init: more script to run before the app.
async function open(browser, { text, store, raw, query = '', locale, init, ctx } = {}) {
  const context = ctx || await browser.newContext({ viewport: { width: 1200, height: 800 }, locale, acceptDownloads: true });
  const page = await context.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  await page.addInitScript(FAKE);
  const entries = Object.assign({}, raw || {});
  if (store !== undefined) entries[STORE_KEY] = JSON.stringify(store);
  else if (text !== undefined) entries[STORE_KEY] = JSON.stringify({ text, pos: 0, seenMicHint: true });
  if (Object.keys(entries).length) {
    await page.addInitScript(`try {
      if (!sessionStorage.getItem('__seeded')) {
        sessionStorage.setItem('__seeded', '1');
        const entries = ${JSON.stringify(entries)};
        for (const k of Object.keys(entries)) localStorage.setItem(k, entries[k]);
      }
    } catch (e) {}`);
  }
  if (init) await page.addInitScript(init);
  await page.goto(APP + query);
  page.ctx = context;
  return page;
}

const current = (page) => page.evaluate(() => document.querySelector('#text .w.current')?.textContent || '(end)');
const status = (page) => page.textContent('#statusText');
const banner = (page) => page.evaluate(() => (document.getElementById('banner').hidden ? '' : document.getElementById('bannerText').textContent));
const say = (page, t, final = true) => page.evaluate(([t, f]) => __say(t, f), [t, final]);
async function start(page) {
  await page.click('#micBtn');
  await page.waitForTimeout(30);
}
// Waits until the app has (re)started Chrome's recognizer n times in total and it's running.
const startedTimes = (page, n, timeout = 3000) =>
  page.waitForFunction((n) => window.__starts >= n && window.__rec.running, n, { timeout });

module.exports = { APP, STORE_KEY, TEXT_KEY, check, finish, open, current, status, banner, say, start, startedTimes };
