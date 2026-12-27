// Replays transcripts through the real page with a fake recognizer and checks where the
// highlight goes. Scenario files:
//   scenarios.json          add one here whenever a real ?debug log shows tracking going wrong
//   scenarios-sermon.json   sermon-reading risks (skips, ad-libs, repeats, names, accents), simulated
//
// A scenario has a script (inline "script", or "scriptFile" relative to tests/) and either:
//
// 1. "stream" + "expectAfter" + "tolerance" (the original shape). Stream ops: "~" = grow an
//    interim result word by word, then finalise it; "i" = one interim result; "f" = one final.
//    Passes when the highlight ends just after the last "expectAfter" word, give or take "tolerance".
//
// 2. "steps": a list of things the reader does, each checked straight away. A step does one of:
//      { "say": "words", "as": "~" }            speak ("~" as above, or "i" / "f")
//      { "results": [["text", false], ...] }     replace the open results; Chrome often sends two
//                                                interim parts, a steady one and a fresh guess
//      { "newSession": true }                    Chrome restarted its session (words in the gap are lost)
//      { "click": "phrase" }                     the reader clicks the first word of the phrase
//    and may check:
//      "after": "phrase"   the highlight should sit just after this phrase, which must appear exactly
//                          once in the script (add words until it does)
//      "stay": true        the highlight should end where it started
//      "tolerance": n      words off that are still fine (default: the scenario's, else 1)
//      "maxAhead": n       during the step it may never get more than n words past the expected place
//                          (or past where it started, if the reader went back). Default 3: jumping
//                          ahead of the reader is worse than lagging
//      "maxBack": n        it may never get more than n words before where the step started
//      "lost": true/false  whether "Lost you" shows when the step ends
//      "neverLost": true   "Lost you" must not show at any moment of the step
//
// Every scenario says where its transcript came from: "source": "simulated" (the default) or
// "real log <date>". Simulated transcripts are our best guess at what Chrome sends; only real logs
// show what it actually does, so say which in reports.
// "known": "why" marks a weakness we know about and haven't fixed (for example because a fix needs
// real-log evidence first). Its failures are listed but don't fail the run; when it starts passing,
// the run says so, so the marker can be removed.
//
//   node tests/regression.js [--only <text>] [--verbose]
const launch = require('./launch.js');
const path = require('path');
const fs = require('fs');
const FAKE = require('./fake-recognizer.js');

const APP = path.resolve(__dirname, '../speech-scroll-app.html');
const FILES = ['scenarios.json', 'scenarios-sermon.json'];
const args = process.argv.slice(2);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1].toLowerCase() : null;
const verbose = args.includes('--verbose');

const norm = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

// Index just after the phrase in the page's words, or an error if it isn't there exactly once.
function anchorEnd(words, phrase, name) {
  const want = phrase.split(/\s+/).map(norm).filter(Boolean);
  const hits = [];
  for (let s = 0; s + want.length <= words.length; s++) {
    if (want.every((w, k) => words[s + k] === w)) hits.push(s + want.length);
  }
  if (hits.length !== 1) throw new Error(`${name}: "${phrase}" appears ${hits.length} times in the script; it must appear exactly once`);
  return hits[0];
}

// Runs in the page: performs the steps and records the highlight after every event.
function runSteps(steps) {
  const all = [...document.querySelectorAll('#text .w')];
  const cur = () => {
    const el = document.querySelector('#text .w.current');
    return el ? Number(el.dataset.s) : all.length;
  };
  const lost = () => document.getElementById('marker').classList.contains('lost');
  const out = [];
  for (const step of steps) {
    const seen = [cur()];
    const lostSeen = [lost()];
    const note = () => { seen.push(cur()); lostSeen.push(lost()); };
    if (step.say !== undefined) {
      const mode = step.as || '~';
      if (mode === '~') {
        const ws = step.say.split(' ');
        for (let i = 1; i <= ws.length; i++) { __say(ws.slice(0, i).join(' '), false); note(); }
        __say(step.say, true);
      } else {
        __say(step.say, mode === 'f');
      }
      note();
    } else if (step.results) {
      __results(step.results);
      note();
    } else if (step.newSession) {
      window.__rec.results = [];
      window.__rec.onstart();
      note();
    } else if (step.click !== undefined) {
      all[step.clickAt].click();
      note();
    }
    const during = seen.slice(1);
    out.push({ start: seen[0], end: seen[seen.length - 1], peak: Math.max(...during), low: Math.min(...during),
      lostEnd: lostSeen[lostSeen.length - 1], lostAny: lostSeen.slice(1).some(Boolean) });
  }
  return out;
}

function context(words, i, before = 4, after = 3) {
  return words.slice(Math.max(0, i - before), i).join(' ') + ' ▶' + (words.slice(i, i + after).join(' ') || '(end)');
}

async function runScenario(browser, s) {
  const script = s.scriptFile ? fs.readFileSync(path.resolve(__dirname, s.scriptFile), 'utf8') : s.script;
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.addInitScript(FAKE);
  await page.addInitScript(`localStorage.setItem('speechScroll.v2', ${JSON.stringify(JSON.stringify({ text: script, pos: 0, seenMicHint: true }))})`);
  await page.goto('file://' + APP);
  await page.click('#micBtn');
  await page.waitForTimeout(30);
  const words = await page.$$eval('#text .w', (els) => els.map((e) => e.textContent.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')));
  const problems = [];
  const lines = [];

  if (s.stream) {
    // Original shape: one check at the end.
    const steps = s.stream.map(([as, say]) => ({ say, as }));
    const got = await page.evaluate(runSteps, steps);
    const idx = got[got.length - 1].end;
    const expected = words.lastIndexOf(norm(s.expectAfter)) + 1;
    if (Math.abs(idx - expected) > s.tolerance) problems.push(`ended at word ${idx}, expected ~${expected}: ${context(words, idx)}`);
    lines.push(`-> ${context(words, idx)} (word ${idx}, expected ~${expected})`);
  } else {
    const steps = s.steps.map((st) => (st.click !== undefined ? Object.assign({}, st, { clickAt: anchorEnd(words, st.click, s.name) - st.click.split(/\s+/).filter((w) => norm(w)).length }) : st));
    const got = await page.evaluate(runSteps, steps);
    got.forEach((g, k) => {
      const st = s.steps[k];
      const label = `step ${k + 1} (${st.say !== undefined ? `"${st.say.slice(0, 40)}${st.say.length > 40 ? '…' : ''}"` : st.click !== undefined ? `click "${st.click}"` : st.newSession ? 'new session' : 'results'})`;
      const tol = st.tolerance !== undefined ? st.tolerance : s.tolerance !== undefined ? s.tolerance : 1;
      let expected = null;
      if (st.after) expected = anchorEnd(words, st.after, s.name);
      else if (st.stay) expected = g.start;
      else if (st.click !== undefined) expected = st.clickAt;
      if (expected !== null) {
        if (Math.abs(g.end - expected) > tol) problems.push(`${label}: ended at ${context(words, g.end)}, expected ${context(words, expected)}`);
        const maxAhead = st.maxAhead !== undefined ? st.maxAhead : s.maxAhead !== undefined ? s.maxAhead : 3;
        // Going back to re-read, the highlight rightly waits where it was until it finds the reader.
        const limit = Math.max(expected, g.start);
        if (g.peak > limit + maxAhead) problems.push(`${label}: jumped ${g.peak - expected} words ahead of the reader, to ${context(words, g.peak)}`);
      }
      if (st.maxBack !== undefined && g.low < g.start - st.maxBack) problems.push(`${label}: jumped back ${g.start - g.low} words, to ${context(words, g.low)}`);
      if (st.lost !== undefined && g.lostEnd !== st.lost) problems.push(`${label}: ${st.lost ? 'expected "Lost you", but it wasn\'t showing' : '"Lost you" was still showing'}`);
      if (st.neverLost && g.lostAny) problems.push(`${label}: "Lost you" showed during the step`);
      if (verbose) lines.push(`${label}: ${g.start} -> ${g.end} (peak ${g.peak}, low ${g.low}${expected !== null ? `, expected ${expected}` : ''}${g.lostAny ? ', lost' : ''}) ${context(words, g.end)}`);
    });
  }
  await ctx.close();
  return { problems, lines };
}

(async () => {
  const scenarios = [];
  for (const file of FILES) {
    const full = path.join(__dirname, file);
    if (!fs.existsSync(full)) continue;
    for (const s of JSON.parse(fs.readFileSync(full, 'utf8'))) scenarios.push(Object.assign({ file }, s));
  }
  const browser = await launch();
  const count = { pass: 0, fail: 0, known: 0, fixed: 0, simulated: 0, real: 0 };
  for (const s of scenarios) {
    if (only && !s.name.toLowerCase().includes(only)) continue;
    const real = /^real/i.test(s.source || '');
    count[real ? 'real' : 'simulated']++;
    const { problems, lines } = await runScenario(browser, s);
    const tag = real ? `[${s.source}]` : '';
    if (!problems.length && !s.known) {
      count.pass++;
      console.log(`PASS  ${s.name} ${tag}${s.stream ? '  ' + lines[0] : ''}`);
    } else if (!problems.length) {
      count.fixed++;
      console.log(`FIXED?  ${s.name} ${tag}  (marked "known" but passes now: remove the marker if that's intended)`);
    } else if (s.known) {
      count.known++;
      console.log(`KNOWN  ${s.name} ${tag}  (${s.known})`);
    } else {
      count.fail++;
      console.log(`FAIL  ${s.name} ${tag}`);
    }
    if (problems.length) for (const p of problems) console.log(`        ${p}`);
    if (verbose && !s.stream) for (const l of lines) console.log(`        ${l}`);
  }
  await browser.close();
  console.log(`${count.simulated + count.real} scenarios (${count.simulated} simulated, ${count.real} from real logs): ` +
    `${count.pass} passed, ${count.fail} failing, ${count.known} known weaknesses${count.fixed ? `, ${count.fixed} known ones now passing` : ''}`);
  process.exit(count.fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
