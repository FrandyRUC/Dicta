"use strict";
const assert = require("assert");
const r = require("../static/recall.js");

const t = (s) => r.recallTokens(s);
const same = (a, b) => assert.deepStrictEqual(t(a), t(b), `${a} / ${b}`);
same("I'd break this", "I would break this");
same("trade-offs", "trade offs");
same("MMoE", "M M O E");
same("optimizing", "optimize");
same("optimized", "optimizes");
same("parts", "part");
same("It's", "it is");
same("Let's", "let us");
same("users’ data", "user data");
assert.deepStrictEqual(t("I am a user"), ["i", "am", "a", "user"]);   // lone a and I stay words

// phrases in a sentence
const v = (phrases, heard, example = "") => r.recallVerdict({ mode: "phrases", phrases, example }, heard);
assert.ok(v(["clarify the requirements"], "First I want to clarify requirements before anything").matched, "article optional");
assert.ok(v(["What are we optimizing for"], "so what are we optimising for here").matched, "a five-word phrase may miss one word");
assert.ok(v(["What are we optimizing for"], "So what are we optimizing for, watch time?").matched);
assert.ok(v(["I'd break this into three parts"], "I would break this down into three parts").matched, "a word in between");
assert.ok(v(["The key advantage of this approach is"], "the key advantage of approach is that").matched, "long phrase may miss one word");
assert.ok(!v(["The key advantage of this approach is"], "the main benefit is that").matched);
const two = v(["clarify the requirements", "Let me start with a few clarifying questions"], "let me clarify the requirements first");
assert.deepStrictEqual([two.hits, two.total, two.matched], [1, 2, false]);
assert.deepStrictEqual(two.phraseHits, [true, false]);
assert.ok(v(["MMoE"], "we used M M O E here").matched);

// whole sentence: 70 % of the content words
const sent = { mode: "sentence", phrases: [], example: "Data drift means the input distribution changes over time." };
assert.ok(r.recallVerdict(sent, "data drift means the input distribution changes").matched);
assert.ok(!r.recallVerdict(sent, "the data changes").matched);

// pass rule and hint timing
assert.strictEqual(r.recallPassed(2, 1, true), true);
assert.strictEqual(r.recallPassed(3, 1, true), false);
assert.strictEqual(r.recallPassed(1, 2, true), false);
assert.strictEqual(r.recallPassed(1, 1, false), false);
assert.strictEqual(r.RECALL_MAX_HINT, 3);

// what was said → the correction, word by word
const d = r.wordDiff("are we design this from the scratch", "Are we designing this from scratch?");
assert.deepStrictEqual(d, [
  { op: "eq", words: ["Are", "we"] }, { op: "del", words: ["design"] }, { op: "ins", words: ["designing"] },
  { op: "eq", words: ["this", "from"] }, { op: "del", words: ["the"] }, { op: "eq", words: ["scratch?"] },
]);
assert.deepStrictEqual(r.wordDiff("same words.", "Same words"), [{ op: "eq", words: ["Same", "words"] }]);
assert.deepStrictEqual(r.wordDiff("", "Hello there."), [{ op: "ins", words: ["Hello", "there."] }]);

// pieces cut at pauses: speech, a 400 ms pause, after at least 1.2 s
const seg = r.createSegmenter();
const cuts = [];
for (let t = 0; t <= 4000; t += 20) {
  const loud = (t >= 100 && t < 1300) || (t >= 2000 && t < 2600);
  if (seg.step(loud, t) === "cut") cuts.push(t);
}
assert.deepStrictEqual(cuts, [1700, 3000]);

// WAV bytes
const wav = r.pcmToWav([new Int16Array([1, -1]), new Int16Array([5])], 16000);
assert.strictEqual(wav.length, 44 + 6);
assert.strictEqual(String.fromCharCode(...wav.slice(0, 4)), "RIFF");
assert.strictEqual(new DataView(wav.buffer).getInt16(48, true), 5);

console.log("recall ok");
