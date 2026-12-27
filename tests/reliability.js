// Reliability checks: what happens when things go wrong around the reader. Chrome's speech service
// stops or fails, the microphone is blocked or unplugged, the internet drops, the page is reloaded
// in the middle of a sermon, the browser's storage is blocked, full or damaged, or the app is open
// in two windows. Uses the fake recognizer, so it shows how the app reacts to each event, not how
// often real Chrome sends it.
// Run: NODE_PATH=$(npm root -g) node tests/reliability.js
const launch = require('./launch.js');
const { STORE_KEY, TEXT_KEY, check, finish, open, current, status, banner, say, start, startedTimes } = require('./helpers.js');

const TEXT = 'Please tell us about you and then come with us to the hall for dinner. We will sing two songs before we eat.';

(async () => {
  const browser = await launch();

  // --- Chrome's speech service stops or fails ---------------------------------------------
  {
    const page = await open(browser, { text: TEXT });
    await start(page);
    await say(page, 'please tell us about you');
    await page.evaluate(() => __end());
    await startedTimes(page, 2);
    await page.waitForTimeout(20);
    check('when Chrome ends its session, listening restarts by itself', (await status(page)) === 'Listening', await status(page));
    await say(page, 'and then come with us');
    check('tracking carries on in the new session, without repeating old words', (await current(page)) === 'to', await current(page));

    await page.evaluate(() => __fail('no-speech'));
    await startedTimes(page, 3);
    await page.waitForTimeout(20);
    check('a "no speech" pause restarts quietly, with no message', (await status(page)) === 'Listening' && !(await banner(page)), await banner(page));
  }
  {
    // Chrome ending sessions every few seconds is normal; only a tight loop should stop listening.
    const page = await open(browser, { text: TEXT });
    await start(page);
    await page.evaluate(() => { const real = Date.now; window.__clock = 0; Date.now = () => real() + window.__clock; });
    for (let i = 0; i < 12; i++) {
      const n = await page.evaluate(() => { window.__clock += 3000; __end(); return window.__starts; });
      await startedTimes(page, n + 1);
    }
    check('sessions ending every 3 seconds for half a minute keep listening', (await status(page)) === 'Listening', await status(page));
    await page.evaluate(() => { window.__clock += 20000; }); // well clear of the spaced-out ends above
    for (let i = 0; i < 6; i++) {
      const n = await page.evaluate(() => { __end(); return window.__starts; });
      if (i < 5) await startedTimes(page, n + 1);
    }
    await page.waitForTimeout(100);
    check('sessions ending again and again at once: stops with a message', (await status(page)) === 'Stopped' && (await banner(page)).includes('keeps stopping'), await banner(page));
    check('...and the button offers Start again', (await page.textContent('#micLabel')) === 'Start');
  }
  {
    const page = await open(browser, { text: TEXT });
    await page.evaluate(() => { const b = document.getElementById('micBtn'); b.click(); b.click(); b.click(); });
    await page.waitForTimeout(300);
    check('Start, Pause, Start in quick succession ends up listening', (await status(page)) === 'Listening' && await page.evaluate(() => window.__rec.running), await status(page));
    await say(page, 'please tell us about you');
    check('...and follows the reader', (await current(page)) === 'and', await current(page));
    await page.evaluate(() => { const b = document.getElementById('micBtn'); b.click(); b.click(); b.click(); });
    await page.waitForTimeout(300);
    check('Pause, Start, Pause in quick succession ends up paused, microphone off', (await status(page)) === 'Not listening' && !(await page.evaluate(() => window.__rec.running)), await status(page));
    await page.evaluate(() => { const b = document.getElementById('micBtn'); b.click(); b.click(); });
    await page.waitForTimeout(300);
    check('Start, Pause straight away leaves the microphone off', !(await page.evaluate(() => window.__rec.running)));
    check('no page errors while toggling', !page.errors.length, page.errors.join('; '));
  }

  // --- Microphone blocked or missing ----------------------------------------------------------
  {
    const page = await open(browser, { text: TEXT });
    await page.evaluate(() => __failNextStart('not-allowed'));
    await page.click('#micBtn');
    await page.waitForTimeout(150);
    check('blocked microphone: stops with a clear message', (await status(page)) === 'Stopped' && (await banner(page)).startsWith('Microphone access is blocked'), await banner(page));
    check('blocked microphone: the button offers Start again', (await page.textContent('#micLabel')) === 'Start');
    await page.waitForTimeout(1000);
    check('blocked microphone: no endless retries, and the clock stays at 0:00',
      (await page.evaluate(() => window.__starts)) === 1 && (await page.textContent('#clockElapsed')) === '0:00',
      `${await page.evaluate(() => window.__starts)} starts, clock ${await page.textContent('#clockElapsed')}`);
    await start(page);
    await page.waitForTimeout(50);
    check('after allowing the microphone, Start works and the message goes', (await status(page)) === 'Listening' && !(await banner(page)), await status(page));

    const messages = {
      'service-not-allowed': 'Chrome won\'t allow speech recognition here',
      'audio-capture': 'No microphone was found',
      'language-not-supported': 'doesn\'t support speech recognition for the selected language'
    };
    await page.click('#micBtn'); // pause; after each error below it's stopped, so one click starts again
    for (const [code, text] of Object.entries(messages)) {
      await page.evaluate((code) => __failNextStart(code), code);
      await page.click('#micBtn');
      await page.waitForTimeout(150);
      check(`"${code}" error: stops and explains`, (await status(page)) === 'Stopped' && (await banner(page)).includes(text), await banner(page));
    }
  }
  {
    const page = await open(browser, { text: TEXT });
    await start(page);
    await say(page, 'please tell us about you and then');
    await page.evaluate(() => __fail('audio-capture'));
    await page.waitForTimeout(100);
    check('microphone unplugged mid-reading: stops with a message and keeps the place',
      (await status(page)) === 'Stopped' && (await banner(page)).includes('No microphone') && (await current(page)) === 'come', await current(page));
    await start(page);
    await say(page, 'come with us to the hall');
    check('...and Start carries on from the same place', (await status(page)) === 'Listening' && (await current(page)) === 'for', await current(page));
  }
  {
    // Microphone check with the microphone blocked: no level meter and no recognition.
    const page = await open(browser, {
      text: TEXT,
      init: 'navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("Permission denied", "NotAllowedError"));'
    });
    await page.keyboard.press('m');
    await page.evaluate(() => __failNextStart('not-allowed'));
    await page.click('#micStartBtn');
    await page.waitForFunction(() => document.getElementById('micVerdict').textContent !== '', null, { timeout: 3000 });
    const verdict = await page.textContent('#micVerdict');
    check('microphone check with the microphone blocked says so', verdict.startsWith('Microphone access is blocked') && (await page.getAttribute('#micVerdict', 'class')).includes('bad'), verdict);
    check('...explains why there is no level meter, and can be tried again',
      (await page.textContent('#micDevice')).startsWith('Couldn\'t show the microphone level') && (await page.textContent('#micStartBtn')) === 'Check again' && !(await page.isDisabled('#micStartBtn')));
  }

  // --- Internet connection ----------------------------------------------------------------------
  {
    const page = await open(browser, { text: TEXT });
    await start(page);
    await page.ctx.setOffline(true);
    await page.evaluate(() => __fail('network'));
    await page.waitForTimeout(150);
    check('offline: says it needs the internet instead of retrying blindly',
      (await status(page)) === 'Stopped' && (await banner(page)).includes('needs an internet connection'), await banner(page));
    await page.ctx.setOffline(false);
    await page.waitForTimeout(800);
    check('a brief Wi-Fi drop: listening resumes by itself when the connection is back',
      (await status(page)) === 'Listening' && await page.evaluate(() => window.__rec.running), await status(page),
      'stops for good at the first error while offline; reported to the bug-fix thread');
  }
  {
    const page = await open(browser, { text: TEXT });
    await start(page);
    for (let k = 1; k <= 3; k++) {
      const n = await page.evaluate(() => { __fail('network'); return window.__starts; });
      if (k < 3) await startedTimes(page, n + 1);
    }
    await page.waitForTimeout(50); // third error: the next try waits 2 seconds
    const t0 = Date.now();
    await page.ctx.setOffline(true);
    await page.ctx.setOffline(false); // fires Chrome's "online" event
    await startedTimes(page, 4, 1500);
    check('when the connection comes back during a retry wait, it reconnects at once', Date.now() - t0 < 1000, `${Date.now() - t0} ms`);
    await say(page, 'please tell us');
    check('...and the Reconnecting status clears once words arrive', (await status(page)) === 'Listening', await status(page));
    await page.waitForTimeout(2200); // the original retry timer fires now
    check('...without a second, clashing start later', (await page.evaluate(() => window.__startFailures)) === 0 && (await status(page)) === 'Listening');
  }

  // --- Reloading or closing the page mid-sermon -----------------------------------------------------
  {
    const page = await open(browser, { text: TEXT });
    await start(page);
    await say(page, 'please tell us about you');
    await page.waitForTimeout(600);
    await page.reload();
    check('after a reload, the same place is highlighted', (await current(page)) === 'and', await current(page));
    check('after a reload, it waits for Start (not listening by itself)', (await status(page)) === 'Not listening');
    await start(page);
    await say(page, 'and then come with us');
    check('...and Start carries on from that place', (await current(page)) === 'to', await current(page));
    check('no page errors after the reload', !page.errors.length, page.errors.join('; '));
  }
  {
    const page = await open(browser, { text: TEXT });
    await start(page);
    await say(page, 'please tell us about you and then come with us');
    await page.reload(); // straight away, within the app's short save delay
    check('reloading straight after reading keeps the latest place', (await current(page)) === 'to', await current(page),
      'the place is saved 0.4 s after each word and not when the page closes; reported to the bug-fix thread');
    await page.click('.w >> text=hall');
    await page.reload();
    check('clicking a word, then closing at once, keeps that place', (await current(page)) === 'hall', await current(page),
      'same cause: the place is saved 0.4 s later');
  }
  {
    // Logitech's R400/R700/R800 clickers send F5 (then Esc) from their slideshow button, and F5 reloads Chrome.
    const page = await open(browser, { text: TEXT });
    await start(page);
    const blocked = await page.evaluate(() => {
      const e = new KeyboardEvent('keydown', { key: 'F5', code: 'F5', bubbles: true, cancelable: true });
      document.body.dispatchEvent(e);
      return e.defaultPrevented;
    });
    check('a clicker\'s slideshow button (F5) doesn\'t reload the page while listening', blocked, '',
      'F5 reloads the page and stops listening mid-sermon; reported to the bug-fix thread');
  }
  {
    const page = await open(browser, { store: { text: TEXT, seenMicHint: true, settings: { cameraMode: true, countdownSecs: 0 } } });
    await start(page);
    await say(page, 'please tell us about you');
    await page.waitForTimeout(600);
    await page.reload();
    const after = await page.evaluate(() => ({
      camera: document.body.classList.contains('camera'),
      listening: document.body.classList.contains('listening'),
      toolbar: getComputedStyle(document.querySelector('.toolbar')).opacity
    }));
    check('camera mode after a reload: still on, not listening, controls showing', after.camera && !after.listening && after.toolbar === '1', JSON.stringify(after));
  }
  {
    // Screen wake lock: Chrome drops it when the window is hidden; the app takes it again on return.
    const page = await open(browser, {
      text: TEXT,
      init: `window.__wake = { requests: 0, releases: 0 };
        let hidden = false;
        Object.defineProperty(document, 'visibilityState', { get: () => (hidden ? 'hidden' : 'visible') });
        window.__setHidden = (h) => { hidden = h; document.dispatchEvent(new Event('visibilitychange')); };
        Object.defineProperty(navigator, 'wakeLock', { value: { request: async () => {
          window.__wake.requests++;
          const lock = new EventTarget();
          lock.release = async () => { window.__wake.releases++; lock.dispatchEvent(new Event('release')); };
          window.__lock = lock;
          return lock;
        } } });`
    });
    await start(page);
    await page.waitForTimeout(50);
    const first = await page.evaluate(() => window.__wake.requests);
    await page.evaluate(async () => { window.__setHidden(true); await window.__lock.release(); });
    await page.evaluate(() => window.__setHidden(false));
    await page.waitForTimeout(50);
    const again = await page.evaluate(() => window.__wake.requests);
    check('keeps the screen awake while listening, and again after switching windows', first === 1 && again === 2, `${first} then ${again}`);
    await page.click('#micBtn');
    await page.waitForTimeout(50);
    check('lets the screen sleep again after Pause', (await page.evaluate(() => window.__wake.releases)) === 2);
  }

  // --- Saved data: blocked, full, damaged, or shared by two windows --------------------------------
  {
    const page = await open(browser, { init: 'Object.defineProperty(window, "localStorage", { get() { throw new DOMException("The operation is insecure.", "SecurityError"); } });' });
    check('storage blocked by the browser: the app still opens with the welcome text', (await page.evaluate(() => document.querySelectorAll('#text .w').length)) > 50 && !page.errors.length, page.errors.join('; '));
    await start(page);
    await say(page, 'welcome to speech scroll reading press the start button');
    check('storage blocked: reading still works', (await current(page)) === 'allow', await current(page));
    check('storage blocked: no page errors', !page.errors.length, page.errors.join('; '));
  }
  {
    const page = await open(browser, {
      text: TEXT,
      init: `const set = Storage.prototype.setItem;
        Storage.prototype.setItem = function (k, v) {
          if (window.__full && k.startsWith('speechScroll.text.')) throw new DOMException('Quota exceeded', 'QuotaExceededError');
          return set.call(this, k, v);
        };`
    });
    await page.evaluate(() => { window.__full = true; });
    await page.keyboard.press('o');
    await page.click('#addPasteBtn');
    await page.fill('#editor', '# A Sermon That Will Not Fit\n\nToo many words.');
    await page.click('#applyBtn');
    check('storage full: adding a sermon says so and keeps the open sermon',
      (await banner(page)).includes('storage for Speech Scroll is full') && (await current(page)) === 'Please', await banner(page));
    await page.keyboard.press('e');
    await page.fill('#editor', TEXT + ' One more sentence.');
    await page.click('#applyBtn');
    await page.keyboard.press('e');
    check('storage full: an edit that can\'t be saved is kept as a draft', (await page.inputValue('#editor')).endsWith('One more sentence.') && (await banner(page)).includes('full'));
    check('storage full: no page errors', !page.errors.length, page.errors.join('; '));
  }
  {
    // The list of sermons is damaged (e.g. a crash mid-save or an older copy of the app), but the texts are fine.
    const text = '# My Precious Sermon\n\nEvery word of this took hours to translate.';
    const page = await open(browser, { raw: { [STORE_KEY]: '{"schema":3,"currentId":"a1","sermons":[{"id":"a1","tit', [TEXT_KEY + 'a1']: text } });
    const kept = await page.evaluate((k) => localStorage.getItem(k), TEXT_KEY + 'a1');
    check('a damaged sermon list does not delete the sermons\' texts', kept === text, kept === null ? 'text deleted' : 'kept',
      'the texts look unused, so the start-up clean-up deletes them; reported to the bug-fix thread');
  }
  {
    const text = '# My Precious Sermon\n\nEvery word of this took hours to translate.';
    const index = { settings: {}, seenMicHint: true, currentId: 'a1', sermons: [{ id: 'a1', title: 'My Precious Sermon', words: 9, added: 1, opened: 1, pos: 3 }] };
    const page = await open(browser, { raw: { [STORE_KEY]: JSON.stringify(index), [TEXT_KEY + 'a1']: text } });
    check('a sermon list saved without a version number keeps its sermons', (await page.textContent('#text h1')) === 'My Precious Sermon', await page.textContent('#text h1'),
      'migrate() treats it as the oldest format and empties the list, then the texts are deleted; reported to the bug-fix thread');
  }
  {
    // A sermon whose text is missing is dropped quietly, and another one opens.
    const index = { schema: 3, settings: {}, seenMicHint: true, currentId: 'gone', sermons: [
      { id: 'gone', title: 'Lost Text', words: 5, added: 2, opened: 2, pos: 0 },
      { id: 'b2', title: 'Still Here', words: 3, added: 1, opened: 1, pos: 1 }] };
    const page = await open(browser, { raw: { [STORE_KEY]: JSON.stringify(index), [TEXT_KEY + 'b2']: '# Still Here\n\nThree more words.' } });
    check('a sermon whose text is missing is skipped and another one opens', (await page.textContent('#text h1')) === 'Still Here' && !page.errors.length, page.errors.join('; '));
  }
  {
    // The installed app and a browser tab (or two windows) share the same saved data.
    const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 } });
    const a = await open(browser, { ctx, text: TEXT });
    const b = await open(browser, { ctx });
    check('two windows: the second one opens the same sermon', (await current(b)) === 'Please');
    await a.keyboard.press('o');
    await a.click('#addPasteBtn');
    await a.fill('#editor', '# Added In Window A\n\nThis sermon was added in the first window.');
    await a.click('#applyBtn');
    await b.click('.w >> text=hall'); // the other window saves its place a moment later
    await b.waitForTimeout(600);
    const c = await open(browser, { ctx });
    await c.keyboard.press('o');
    const names = await c.$$eval('#libraryList .name', (els) => els.map((e) => e.textContent));
    check('two windows: a sermon added in one survives the other saving its place', names.includes('Added In Window A'), names.join(' | '),
      'each window saves its own copy of the list, and the start-up clean-up then deletes the "unused" text; reported to the bug-fix thread');
    await ctx.close();
  }

  // --- Language ---------------------------------------------------------------------------------
  {
    const page = await open(browser, { text: TEXT, locale: 'ko-KR' });
    check('a Korean-language Chrome starts with English (US) recognition', (await page.inputValue('#lang')) === 'en-US', await page.inputValue('#lang'));
    await start(page);
    await page.keyboard.press('s');
    await page.selectOption('#lang', 'en-GB');
    await startedTimes(page, 2);
    await page.waitForTimeout(30);
    check('changing the language while listening restarts with the new language and keeps listening',
      (await page.evaluate(() => window.__rec.lang)) === 'en-GB' && (await status(page)) === 'Listening', await status(page));
  }

  await browser.close();
  process.exit(finish());
})().catch((e) => { console.error(e); process.exit(1); });
