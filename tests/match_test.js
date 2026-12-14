// Run with: node tests/match_test.js  (also run by tests/test_match.py)
"use strict";
const assert = require("assert");
const { matchSentence, reachedEnd, units, isTechnical } = require("../static/match.js");

const cases = [];
const check = (name, fn) => cases.push([name, fn]);
const score = (s, heard) => { const m = matchSentence(s, heard); return Math.round((m.said.size / m.n) * 100); };
const missing = (s, heard) => {
  const m = matchSentence(s, heard);
  return [...Array(m.n).keys()].filter((i) => !m.said.has(i)).map((i) => units(s)[i]);
};

const S1 = "We replaced DeepFM with MMoE to model clicks and watch time together.";

check("terms split by the recogniser are joined back", () => {
  assert.strictEqual(score(S1, "we replaced deep FM with MMOE to model clicks and watch time together"), 100);
  assert.strictEqual(score(S1, "we replaced deep fm with M M O E to model clicks and watch time together"), 100);
  assert.strictEqual(score(S1, "we replaced deepfm with mmo e to model clicks and watch time together"), 100);
});

check("a term written as something else still counts when something was said there", () => {
  const m = matchSentence(S1, "we replaced deep film with emmy to model clicks and watch time together");
  assert.strictEqual(m.said.size, m.n);
  assert.deepStrictEqual([...m.lenient].map((i) => units(S1)[i]), ["deepfm", "mmoe"]);
});

check("a term skipped entirely is still marked", () => {
  assert.deepStrictEqual(missing(S1, "we replaced with to model clicks and watch time together"), ["deepfm", "mmoe"]);
});

check("ordinary words get no benefit of the doubt", () => {
  assert.deepStrictEqual(missing(S1, "we replaced deep FM with MMOE to model clips and watch time together"), ["click"]);
});

check("contractions, plurals, possessives and hyphens compare equal", () => {
  assert.strictEqual(score("I'd start with a simple baseline.", "I would start with a simple baseline"), 100);
  assert.strictEqual(score("Check each group's metrics and the trade-off.", "check each groups metric and the trade off"), 100);
});

check("which words count as terms", () => {
  for (const w of ["DeepFM", "MMoE", "XGBoost", "CTR", "ESMM", "GPT-4"]) assert.ok(isTechnical(w), w);
  for (const w of ["model", "Before", "I'd", "top-k", "A"]) assert.ok(!isTechnical(w), w);
});

check("reaching the end with a term as the last word", () => {
  const s = "For multi-task learning we use MMoE.";
  assert.ok(reachedEnd(s, "for multi task learning we use M M O E"));
  assert.ok(reachedEnd(s, "for multi task learning we use emmy"));
  assert.ok(!reachedEnd(s, "for multi task"));
});

check("hyphenated words written as one word by the recogniser", () => {
  const s = "For multi-task learning we use MMoE.";
  for (const h of ["for multitask learning we use mmoe", "for multitasking learning we use mmoe",
                   "for multi task learning we use mmoe", "for multi-task learning we use mmoe"]) {
    assert.deepStrictEqual(missing(s, h), [], h);
  }
  assert.strictEqual(score("We re-rank the candidates.", "we rerank the candidates"), 100);
  assert.deepStrictEqual(missing(s, "for learning we use mmoe"), ["multi", "task"]);   // really skipped
});

check("one word written as two by the recogniser", () => {
  assert.strictEqual(score("We built a new dataset.", "we built a new data set"), 100);
  assert.strictEqual(score("Check the user embeddings.", "check the user embed dings"), 100);
  // short words are not glued together by chance
  assert.deepStrictEqual(missing("It is an issue.", "it is a n issue"), ["an"]);
});

check("near-miss candidates: one unheard word in one word's place", () => {
  const { nearCandidates } = require("../static/match.js");
  const s = "We rolled back the deployment and checked the metrics.";
  const m = matchSentence(s, "we road back the deployment and checked the matrix");
  assert.deepStrictEqual(nearCandidates(s, m).map((c) => [c.word, c.heard]), [["rolled", "road"], ["metrics", "matrix"]]);
  const skipped = matchSentence(s, "we back the deployment and checked the metrics");
  assert.deepStrictEqual(nearCandidates(s, skipped), []);       // nothing heard in its place
});

check("a single term in word drill", () => {
  assert.strictEqual(score("DeepFM", "deep FM"), 100);
  assert.strictEqual(score("DeepFM", ""), 0);
});

let failed = 0;
for (const [name, fn] of cases) {
  try { fn(); console.log("ok  ", name); }
  catch (e) { failed++; console.log("FAIL", name, "-", e.message); }
}
process.exit(failed ? 1 : 0);
