// Run with: node tests/vad_test.js  (also run by tests/test_vad.py)
"use strict";
const assert = require("assert");
const { createVad, expectedSpeakingMs } = require("../static/vad.js");

const FPS = 60, DT = 1000 / FPS;
let seed = 1;
const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };

// segments: [ms, kind, level]; speech rises and falls like syllables, 4 a second
function trace(segments, noise = 0.003) {
  const out = [];
  let t = 0;
  for (const [ms, kind, level] of segments) {
    for (let s = 0; s < ms; s += DT, t += DT) {
      let v = noise * (0.7 + 0.6 * rand());
      if (kind === "speech") v += level * (0.25 + 0.75 * Math.abs(Math.sin(Math.PI * 4 * t / 1000)));
      if (kind === "beep") v += level;
      out.push(v);
    }
  }
  return out;
}

function run(levels, opts, reachAt = null) {
  const vad = createVad(opts);
  for (let i = 0; i < levels.length; i++) {
    if (reachAt !== null && i * DT >= reachAt) vad.setReachedEnd(true);
    const r = vad.step(levels[i], i * DT);
    if (r.action) return { action: r.action, at: i * DT };
  }
  return { action: null, at: levels.length * DT };
}

const sentence = "Let me clarify the requirements before discussing the architecture.";
const expectedMs = expectedSpeakingMs(sentence);
const cases = [];
function check(name, fn) { cases.push([name, fn]); }

check("speaks at once, thinks for 1.6 s mid-sentence: waits for the end", () => {
  const r = run(trace([[2000, "speech", 0.08], [1600, "quiet"], [2500, "speech", 0.08], [6000, "quiet"]]), { expectedMs });
  assert.strictEqual(r.action, "stop");
  assert.ok(r.at > 6100 + 1400 && r.at < 6100 + 2000, `stopped at ${r.at}`);
});

check("start beep leaking into the mic does not raise the background level", () => {
  const r = run(trace([[200, "beep", 0.3], [300, "quiet"], [5000, "speech", 0.06], [5000, "quiet"]]), { expectedMs });
  assert.strictEqual(r.action, "stop");
  assert.ok(r.at > 5500 + 1400 && r.at < 5500 + 2000, `stopped at ${r.at}`);
});

check("quiet speaker is still heard", () => {
  const r = run(trace([[400, "quiet"], [5000, "speech", 0.02], [5000, "quiet"]], 0.002), { expectedMs });
  assert.strictEqual(r.action, "stop");
  assert.ok(r.at > 5400 + 1400 && r.at < 5400 + 2000, `stopped at ${r.at}`);
});

check("noisy room: still stops after the sentence", () => {
  const r = run(trace([[400, "quiet"], [5500, "speech", 0.1], [8000, "quiet"]], 0.02), { expectedMs });
  assert.strictEqual(r.action, "stop");
  assert.ok(r.at > 5900 + 1400 && r.at < 5900 + 3500, `stopped at ${r.at}`);
});

check("a pause before most of the sentence is said needs 4 s", () => {
  // says three words, stops for 3 s, carries on
  const r = run(trace([[300, "quiet"], [1200, "speech", 0.08], [3000, "quiet"], [3500, "speech", 0.08], [5000, "quiet"]]), { expectedMs });
  assert.ok(r.at > 8000, `stopped too early at ${r.at}`);
});

check("nothing said: gives up after 7 s", () => {
  const r = run(trace([[10000, "quiet"]]), { expectedMs });
  assert.deepStrictEqual([r.action, Math.round(r.at / 100)], ["nospeech", 70]);
});

check("a single cough does not count as speaking", () => {
  const r = run(trace([[500, "quiet"], [80, "beep", 0.2], [9000, "quiet"]]), { expectedMs });
  assert.strictEqual(r.action, "nospeech");
});

check("fast speaker: once the end is heard, 0.7 s of quiet ends it", () => {
  // the whole sentence in 2.5 s, well inside the time estimate
  const levels = trace([[300, "quiet"], [2500, "speech", 0.08], [6000, "quiet"]]);
  const slow = run(levels, { expectedMs });
  assert.ok(slow.at > 2800 + 3900, `without recognition it waits 4 s, stopped at ${slow.at}`);
  const fast = run(levels, { expectedMs }, 3000);  // recognition catches up 0.2 s later
  assert.ok(fast.at > 2800 + 600 && fast.at < 2800 + 1000, `stopped at ${fast.at}`);
});

check("end not heard, sentence mostly said by time: 1.5 s of quiet ends it", () => {
  const len = Math.round(expectedMs);           // spoke for about the expected time
  const r = run(trace([[300, "quiet"], [len, "speech", 0.08], [6000, "quiet"]]), { expectedMs });
  const wait = r.at - (300 + len);
  assert.ok(wait > 1300 && wait < 1800, `waited ${wait}`);
});

check("every sentence ends the same time after the last word once heard", () => {
  const ends = [2500, 4000, 6000].map((len) => {
    const r = run(trace([[300, "quiet"], [len, "speech", 0.08], [6000, "quiet"]]),
      { expectedMs }, 300 + len + 200);
    return r.at - (300 + len);
  });
  assert.ok(Math.max(...ends) - Math.min(...ends) < 150, `waits ${ends.join(", ")}`);
});

check("expected time follows the model reading when known", () => {
  assert.ok(expectedSpeakingMs("one two three") < expectedSpeakingMs(sentence));
  assert.strictEqual(expectedSpeakingMs(sentence), 600 + 9 * 450);
  assert.ok(Math.abs(expectedSpeakingMs(sentence, 3000) - (600 + 3450)) < 1e-6);
});

let failed = 0;
for (const [name, fn] of cases) {
  try { fn(); console.log("ok  ", name); }
  catch (e) { failed++; console.log("FAIL", name, "-", e.message); }
}
process.exit(failed ? 1 : 0);
