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

/* The hint ladder in recall: 1 nothing but the Chinese (the question),
   3 the answer was looked at (H, or RECALL_PEEK_MS of silence). Rung 2 (English
   keywords) is no longer shown; it stays valid for tries saved before. */
const RECALL_MAX_HINT = 3;
const RECALL_PEEK_MS = 10000;

/* Word-level changes from what was said to the corrected sentence:
   [{op: "eq" | "del" | "ins", words: [...]}]. Words are compared without case
   or punctuation; the words returned are as written. */
function wordDiff(said, corrected) {
  const a = String(said || "").split(/\s+/).filter(Boolean);
  const b = String(corrected || "").split(/\s+/).filter(Boolean);
  const key = (w) => w.toLowerCase().replace(/[^a-z0-9'’]/g, "").replace(/’/g, "'");
  const ka = a.map(key), kb = b.map(key);
  const n = a.length, m = b.length;
  const L = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      L[i][j] = ka[i] === kb[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    }
  }
  const ops = [];
  const push = (op, w) => {
    const last = ops[ops.length - 1];
    if (last && last.op === op) last.words.push(w); else ops.push({ op, words: [w] });
  };
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (ka[i] === kb[j]) { push("eq", b[j]); i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) { push("del", a[i]); i++; }
    else { push("ins", b[j]); j++; }
  }
  while (i < n) push("del", a[i++]);
  while (j < m) push("ins", b[j++]);
  return ops;
}

/* Cuts speech into pieces at short pauses, so each piece can be transcribed while
   the rest is still being said. step(loud, now) → "cut" when a piece is ready. */
function createSegmenter(opts = {}) {
  const o = { pauseMs: 400, minSpeechMs: 300, minPieceMs: 1200, ...opts };
  let start = null, last = null, speech = 0, quietSince = null;
  return {
    step(loud, now) {
      if (start === null) { start = now; last = now; }
      const dt = Math.min(100, now - last);
      last = now;
      if (loud) { speech += dt; quietSince = null; return null; }
      if (quietSince === null) quietSince = now;
      if (speech >= o.minSpeechMs && now - quietSince >= o.pauseMs && now - start >= o.minPieceMs) {
        start = now; speech = 0; quietSince = null;
        return "cut";
      }
      return null;
    },
    speechMs: () => speech,
    options: o,
  };
}

/* 16-bit mono PCM pieces → a WAV file's bytes. */
function pcmToWav(pieces, rate = 16000) {
  const samples = pieces.reduce((n, p) => n + p.length, 0);
  const buf = new ArrayBuffer(44 + samples * 2);
  const v = new DataView(buf);
  const str = (off, s) => { for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i)); };
  str(0, "RIFF"); v.setUint32(4, 36 + samples * 2, true); str(8, "WAVE");
  str(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, "data"); v.setUint32(40, samples * 2, true);
  let off = 44;
  for (const p of pieces) for (let i = 0; i < p.length; i++, off += 2) v.setInt16(off, p[i], true);
  return new Uint8Array(buf);
}

if (typeof module !== "undefined") {
  module.exports = { recallTokens, recallStem, phraseHit, recallVerdict, recallPassed, RECALL_MAX_HINT, RECALL_PEEK_MS, wordDiff, createSegmenter, pcmToWav };
}
