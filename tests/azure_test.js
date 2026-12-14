// Run with: node tests/azure_test.js  (also run by tests/test_azure.py)
"use strict";
const assert = require("assert");
Object.assign(global, require("../static/match.js"));
const { analyzeAzure, describeTiming } = require("../static/azure.js");

const S = "We rolled back the deployment when the new model caused issues.";
const T = 1e7;
const word = (Word, start, dur, acc, extra = {}) => ({
  Word, Offset: Math.round(start * T), Duration: Math.round(dur * T),
  PronunciationAssessment: { AccuracyScore: acc, ErrorType: extra.error || "None",
    Feedback: { Prosody: { Break: { ErrorTypes: extra.break || ["None"] }, Intonation: { ErrorTypes: extra.into || [] } } } },
  Phonemes: extra.phonemes,
});
const detail = {
  PronunciationAssessment: { AccuracyScore: 78, FluencyScore: 70, CompletenessScore: 92, ProsodyScore: 64, PronScore: 74.6 },
  Words: [
    word("we", 0.5, 0.2, 98),
    word("rolled", 0.7, 0.4, 41, { error: "Mispronunciation", phonemes: [
      { Phoneme: "r", PronunciationAssessment: { AccuracyScore: 90 } },
      { Phoneme: "oʊ", PronunciationAssessment: { AccuracyScore: 85 } },
      { Phoneme: "l", PronunciationAssessment: { AccuracyScore: 12 } },
      { Phoneme: "d", PronunciationAssessment: { AccuracyScore: 70 } }] }),
    word("back", 1.1, 0.3, 95),
    word("the", 1.4, 0.1, 90),
    word("deployment", 2.3, 0.6, 88, { break: ["UnexpectedBreak"] }),   // 0.8 s gap before it
    word("when", 2.9, 0.2, 92),
    word("the", 0, 0, 0, { error: "Omission" }),
    word("new", 3.1, 0.2, 90, { into: ["Monotone"] }),
    word("um", 3.3, 0.2, 0, { error: "Insertion" }),
    word("model", 3.5, 0.3, 93),
    word("caused", 3.8, 0.4, 85),
    word("issues", 4.2, 0.5, 90),
  ],
};

const cases = [];
const check = (name, fn) => cases.push([name, fn]);
const words = (s, set) => [...set].map((i) => units(s)[i]);

check("scores: the overall PronScore, subscores as given", () => {
  const r = analyzeAzure(S, detail);
  assert.deepStrictEqual([r.score, r.accuracy, r.fluency, r.completeness, r.prosody], [75, 78, 70, 92, 64]);
});

check("problem words: mispronounced, and the omitted one", () => {
  const r = analyzeAzure(S, detail);
  assert.deepStrictEqual(words(S, r.problemUnits), ["rolled", "the"]);
});

check("the sound to watch is marked in Azure's IPA", () => {
  const r = analyzeAzure(S, detail);
  const f = r.focus.get(1);
  assert.strictEqual(f.word, "rolled");
  assert.deepStrictEqual(f.segments.filter((s) => s.bad).map((s) => s.text), ["l"]);
});

check("timing: pace, the pause and where, prosody feedback", () => {
  const t = analyzeAzure(S, detail).timing;
  assert.deepStrictEqual(t.pauses, [{ before: "deployment", sec: 0.8 }]);
  assert.ok(t.wpm > 100 && t.wpm < 160, String(t.wpm));
  assert.deepStrictEqual(t.unexpectedBreak, ["deployment"]);
  assert.ok(t.monotone);
  const lines = describeTiming(t);
  assert.ok(lines[0].includes("停顿 1 次") && lines[0].includes("deployment 前 0.8 秒"), lines[0]);
  assert.ok(lines[1].includes("不该停的地方停了") && lines[1].includes("语调偏平"), lines[1]);
});

check("a single word: accuracy is the score, no fluency or prosody", () => {
  const one = { PronunciationAssessment: { AccuracyScore: 62, PronScore: 80, FluencyScore: 100 },
    Words: [word("metrics", 0.3, 0.6, 62, { error: "Mispronunciation", phonemes: [
      { Phoneme: "m", PronunciationAssessment: { AccuracyScore: 95 } },
      { Phoneme: "ɛ", PronunciationAssessment: { AccuracyScore: 40 } },
      { Phoneme: "t", PronunciationAssessment: { AccuracyScore: 90 } }] })] };
  const r = analyzeAzure("metrics", one, true);
  assert.deepStrictEqual([r.score, r.fluency, r.prosody], [62, null, null]);
  assert.deepStrictEqual(r.focus.get(0).segments.filter((s) => s.bad).map((s) => s.text), ["ɛ"]);
});

check("nothing wrong: no focus, smooth timing", () => {
  const clean = { PronunciationAssessment: { PronScore: 96 }, Words: [word("we", 0, 0.2, 99), word("ran", 0.2, 0.3, 97), word("it", 0.5, 0.2, 98)] };
  const r = analyzeAzure("We ran it.", clean);
  assert.strictEqual(r.focus.size, 0);
  assert.ok(describeTiming(r.timing)[0].includes("没有明显停顿"));
});

let failed = 0;
for (const [name, fn] of cases) {
  try { fn(); console.log("ok  ", name); }
  catch (e) { failed++; console.log("FAIL", name, "-", e.message); }
}
process.exit(failed ? 1 : 0);
