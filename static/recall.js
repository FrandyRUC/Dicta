"use strict";

/* Recall (level 2, see docs/UNITS.md): was what there is to learn in a
   sentence said, from memory? Free of the DOM so it can be tested
   (tests/recall_test.js).

   Lenient on purpose: case, punctuation, contractions (I'd / I would),
   hyphens (trade-offs / trade offs), plural and tense endings, and
   abbreviations said letter by letter (M M O E / MMoE) all count as the same.
   A phrase may have a word or two said in between, and a long phrase may miss
   one word. Articles (a, an, the) are not checked. */

const RECALL_STOP = new Set([
  "a", "an", "the", "and", "or", "but", "so", "if", "as", "at", "by", "for", "from", "in",
  "into", "of", "on", "to", "with", "is", "are", "was", "were", "be", "been", "am", "do",
  "does", "did", "not", "will", "would", "can", "could", "should", "have", "has", "had",
  "i", "we", "you", "they", "he", "she", "it", "its", "us", "me", "my", "our", "your",
  "their", "this", "that", "these", "those", "there", "then", "than", "what", "which",
  "let", "just", "some", "about", "like", "also", "very", "really", "us",
]);

const RECALL_CONTRACTIONS = [
  [/\bwon't\b/g, "will not"], [/\bcan't\b/g, "can not"], [/\blet's\b/g, "let us"],
  [/n't\b/g, " not"], [/'re\b/g, " are"], [/'ve\b/g, " have"], [/'ll\b/g, " will"],
  [/'d\b/g, " would"], [/'m\b/g, " am"],
  [/\b(it|that|there|here|what|who|where|how)'s\b/g, "$1 is"],
];

/* Words in a comparable form. */
function recallTokens(text) {
  let t = String(text || "").toLowerCase().replace(/[’‘`]/g, "'");
  for (const [re, to] of RECALL_CONTRACTIONS) t = t.replace(re, to);
  t = t.replace(/'s\b/g, "");                       // possessive
  const raw = t.replace(/[^a-z0-9']+/g, " ").replace(/'/g, "").split(/\s+/).filter(Boolean);
  // letters said one by one ("m m o e") become one word, like the written abbreviation
  const out = [];
  let run = "";
  for (const w of raw) {
    if (w.length === 1 && /[a-z]/.test(w) && w !== "a" && w !== "i") { run += w; continue; }
    if (run) { out.push(run); run = ""; }
    out.push(w);
  }
  if (run) out.push(run);
  return out.map(recallStem);
}

function recallStem(w) {
  let s = w;
  if (s.length > 5 && s.endsWith("ing")) s = s.slice(0, -3).replace(/(.)\1$/, "$1");
  else if (s.length > 4 && (s.endsWith("ied") || s.endsWith("ies"))) s = s.slice(0, -3) + "y";
  else if (s.length > 4 && s.endsWith("ed")) s = s.slice(0, -2).replace(/(.)\1$/, "$1");
  else if (s.length > 4 && /(ss|sh|ch|x)es$/.test(s)) s = s.slice(0, -2);
  else if (s.length > 4 && s.endsWith("s") && !s.endsWith("ss")) s = s.slice(0, -1);
  // optimize / optimizing / optimized all end up as "optimiz"
  if (s.length > 4 && s.endsWith("e")) s = s.slice(0, -1);
  return s;
}

/* How many of a phrase's words must be there. */
function recallNeeded(n) {
  if (n <= 3) return n;
  if (n <= 7) return n - 1;
  return Math.ceil(0.8 * n);
}

/* Was the phrase said? Its words in order, within a window a few words longer than it. */
const RECALL_ARTICLES = new Set(["a", "an", "the"]);

function phraseHit(phrase, heardAll) {
  // a or the: either will do, or none
  const p = recallTokens(phrase).filter((w) => !RECALL_ARTICLES.has(w));
  const heardToks = heardAll.filter((w) => !RECALL_ARTICLES.has(w));
  if (!p.length) return true;
  const span = p.length + 3;
  let best = 0;
  for (let j = 0; j < heardToks.length; j++) {
    let k = 0, got = 0;
    for (let h = j; h < Math.min(heardToks.length, j + span) && k < p.length; h++) {
      // the next phrase word, or the one after it when one is missing
      if (heardToks[h] === p[k]) { got++; k++; }
      else if (k + 1 < p.length && heardToks[h] === p[k + 1] && p.length > 3) { got++; k += 2; }
    }
    best = Math.max(best, got);
    if (best >= p.length) break;
  }
  return best >= recallNeeded(p.length);
}

/* info: {phrases, mode, example}; heard: what was said.
   → {hits, total, matched, phraseHits} */
function recallVerdict(info, heard) {
  const h = recallTokens(heard);
  if (info.mode === "phrases" && info.phrases && info.phrases.length) {
    const phraseHits = info.phrases.map((p) => phraseHit(p, h));
    const hits = phraseHits.filter(Boolean).length;
    return { hits, total: phraseHits.length, matched: hits === phraseHits.length, phraseHits };
  }
  // the sentence as a whole: 70 % of its content words
  const heardSet = new Set(h);
  const words = [...new Set(recallTokens(info.example).filter((w) => !RECALL_STOP.has(w)))];
  const hits = words.filter((w) => heardSet.has(w)).length;
  return { hits, total: words.length, matched: words.length > 0 && hits >= Math.ceil(0.7 * words.length), phraseHits: [] };
}

/* Same rule as the server (db.recall_passed). */
function recallPassed(hint, tryNo, matched) {
  return !!matched && tryNo === 1 && hint <= 2;
}

/* The hint ladder in recall: 1 the Chinese only (always shown, it is the
   question), 2 English keywords, 3 the first half of the sentence. */
const RECALL_MAX_HINT = 3;

/* Hint rung from how long nothing was said: reading the Chinese takes a few
   seconds, so keywords come at 8 s and the first half at 14 s. */
function hintForSilence(ms) {
  if (ms < 8000) return 1;
  return ms < 14000 ? 2 : 3;
}

if (typeof module !== "undefined") {
  module.exports = { recallTokens, recallStem, phraseHit, recallVerdict, recallPassed, hintForSilence, RECALL_MAX_HINT };
}
