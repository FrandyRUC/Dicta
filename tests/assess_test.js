// Pauses measured from the loudness of an answer (static/assess.js speechStats).
const assert = require("assert");
const { speechStats } = require("../static/assess.js");

const F = 0.02;
const frames = (spec) => spec.flatMap(([sec, level]) => Array(Math.round(sec / F)).fill(level));
const Q = 0.002, S = 0.05;
const rms = frames([
  [1.0, Q], [0.06, S], [0.5, Q],   // a click before speaking: not speech
  [2.0, S], [0.3, Q],              // a 0.3 s gap between words: not a pause
  [1.5, S], [0.8, Q],              // a pause
  [2.0, S], [2.5, Q],              // a long pause: searching for words
  [1.0, S], [3.0, Q],              // silence after the answer: not counted
]);
const r = speechStats(rms);
assert.strictEqual(r.pauses, 2, "pauses");
assert.strictEqual(r.long_pauses, 1, "long pauses");
assert.strictEqual(r.longest_pause_s, 2.5);
assert.ok(Math.abs(r.speech_s - (2 + 0.3 + 1.5 + 0.8 + 2 + 2.5 + 1)) < 0.05, "speech span " + r.speech_s);

// a noisier room: same answer on a higher floor, same result
const noisy = rms.map((v) => (v === Q ? 0.01 : 0.12));
assert.deepStrictEqual(speechStats(noisy), r);

assert.deepStrictEqual(speechStats(frames([[3, Q]])), { speech_s: 0, pauses: 0, long_pauses: 0, longest_pause_s: 0 });
console.log("ok   assessment pauses");
