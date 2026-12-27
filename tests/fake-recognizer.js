// Shared test helper: a stand-in for Chrome's SpeechRecognition that tests drive by hand.
// It copies the parts of real Chrome that the app depends on:
//  - start() while a session is still running throws InvalidStateError, as Chrome does. A session
//    runs from start() until its end event, so start() straight after abort() also throws.
//  - abort() and stop() end the session a moment later with an end event.
//  - an error event is followed by an end event.
// Helpers for tests:
//   __say(text, isFinal)      deliver a result the way Chrome does (the latest interim result is
//                             replaced until it becomes final)
//   __results([[text, isFinal], ...])  replace every result after the last final one with these.
//                             Chrome often sends two interim parts: a steady one and a fresh guess.
//   __fail(code)              an error ('network', 'not-allowed', 'no-speech', ...), then the end event
//   __end()                   Chrome ends the session by itself, with no error (it does every so often)
//   __failNextStart(code)     the next start() fails with this error instead of opening the microphone,
//                             as when the microphone is blocked or missing
//   __starts                  how many times start() succeeded on the newest recognizer
//   __startFailures           how many start() calls threw because a session was still running
module.exports = `
  window.__startFailures = 0;
  window.__nextStartError = null;
  class FakeSR {
    constructor() { this.results = []; this.running = false; window.__rec = this; window.__starts = 0; }
    start() {
      if (this.running) {
        window.__startFailures++;
        throw new DOMException("Failed to execute 'start' on 'SpeechRecognition': recognition has already started.", 'InvalidStateError');
      }
      this.running = true;
      window.__starts++;
      this.results = [];
      const error = window.__nextStartError;
      window.__nextStartError = null;
      setTimeout(() => {
        if (!this.running) return;
        if (error) {
          this.onerror && this.onerror({ error });
          this._end();
          return;
        }
        this.onstart && this.onstart();
        this.onaudiostart && this.onaudiostart();
      }, 0);
    }
    _end() {
      if (!this.running) return;
      this.running = false;
      this.onend && this.onend();
    }
    abort() { setTimeout(() => this._end(), 0); }
    stop() { this.abort(); }
  }
  window.webkitSpeechRecognition = FakeSR;
  window.SpeechRecognition = FakeSR;
  const item = (text, isFinal) => Object.assign([{ transcript: text }], { isFinal: !!isFinal });
  window.__say = (text, isFinal) => {
    const r = window.__rec;
    const last = r.results[r.results.length - 1];
    if (last && !last.isFinal) r.results[r.results.length - 1] = item(text, isFinal);
    else r.results.push(item(text, isFinal));
    r.onresult({ results: r.results, resultIndex: r.results.length - 1 });
  };
  window.__results = (list) => {
    const r = window.__rec;
    let keep = r.results.length;
    while (keep > 0 && !r.results[keep - 1].isFinal) keep--;
    r.results.length = keep;
    for (const [text, isFinal] of list) r.results.push(item(text, isFinal));
    r.onresult({ results: r.results, resultIndex: keep });
  };
  window.__fail = (error) => {
    const r = window.__rec;
    r.onerror && r.onerror({ error });
    setTimeout(() => r._end(), 0);
  };
  window.__end = () => window.__rec._end();
  window.__failNextStart = (error) => { window.__nextStartError = error; };
`;
