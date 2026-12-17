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
assert.deepStrictEqual([0, 7999, 8000, 13999, 14000, 60000].map((ms) => r.hintForSilence(ms)), [1, 1, 2, 2, 3, 3]);
assert.strictEqual(r.RECALL_MAX_HINT, 3);

console.log("recall ok");
