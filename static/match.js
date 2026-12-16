"use strict";

/* Comparing what was said (as the speech recogniser wrote it) with the sentence.
   Free of the DOM so it can be tested with real recogniser output
   (tests/match_test.js). */

function tokens(text) {
  return text.match(/[A-Za-z0-9]+(?:['’\-][A-Za-z0-9]+)*/g) || [];
}

function norm(word) {
  return word.toLowerCase().replace(/’/g, "'");
}

/* Contractions written out, so "I'd" and "I would" compare equal: the browser
   recogniser writes them either way. */
const CONTRACTIONS = {
  "i'd": "i would", "i'm": "i am", "i've": "i have", "i'll": "i will",
  "we're": "we are", "we've": "we have", "we'd": "we would", "we'll": "we will",
  "you're": "you are", "they're": "they are", "it's": "it is", "that's": "that is",
  "there's": "there is", "here's": "here is", "what's": "what is", "let's": "let us",
  "don't": "do not", "doesn't": "does not", "didn't": "did not", "isn't": "is not",
  "aren't": "are not", "wasn't": "was not", "can't": "can not", "cannot": "can not",
  "won't": "will not", "shouldn't": "should not", "wouldn't": "would not",
};

/* One written word → the units compared when scoring. Hyphens split
   ("trade-off" = "trade off"), contractions are written out, and a possessive
   or plural s is dropped ("group's" = "groups" = "group"). */
function tokenUnits(word) {
  const w = norm(word);
  const out = [];
  for (const part of (CONTRACTIONS[w] || w).split(/[-\s]+/)) {
    let u = part.replace(/'s$/, "").replace(/'/g, "");
    if (u.length > 3 && u.endsWith("s") && !u.endsWith("ss")) u = u.slice(0, -1);
    if (u) out.push(u);
  }
  return out;
}

function units(text) {
  return tokens(text).flatMap(tokenUnits);
}

/* A model name or acronym the recogniser does not know as a word:
   DeepFM, MMoE, XGBoost, CTR, ESMM, GPT-4, top-k is not (all lower case). */
function isTechnical(word) {
  return /[A-Z].*[A-Z]/.test(word) || /\d/.test(word);
}

/* How a technical token is said, as words Azure can expect: an abbreviation's
   letters apart (MMoE → M M O E, SLO → S L O, LLMs → L L M), a word part kept
   (DeepFM → Deep F M, XGBoost → X G Boost), digits apart from letters
   (P99 → P 99). Names with no run of capitals (PyTorch) are left as they are. */
function spokenParts(tok) {
  const parts = [];
  for (const piece of tok.split(/[-‐]/)) {
    if (!piece) continue;
    if (/^[A-Z]+(?:o[A-Z]+)+$/.test(piece)) { parts.push(...piece.toUpperCase()); continue; }  // MMoE, CoT
    if (!/[A-Z]{2}|\d/.test(piece)) { parts.push(piece); continue; }
    const plural = piece.match(/^([A-Z]{2,})s$/);                                              // LLMs, GPUs
    if (plural) { parts.push(...plural[1]); continue; }
    for (const chunk of piece.match(/[A-Z]{2,}(?![a-z])|[A-Z][a-z]+|[a-z]+|\d+|[A-Z]/g) || []) {
      if (/^[A-Z]{2,}$/.test(chunk)) parts.push(...chunk);
      else parts.push(chunk);
    }
  }
  return parts.length ? parts : [tok];
}

/* The units Azure is compared against for a token: letters of an abbreviation, else as usual. */
function azureUnits(tok) {
  return isTechnical(tok) ? spokenParts(tok).flatMap((p) => tokenUnits(p)) : tokenUnits(tok);
}

/* The sentence as Azure should expect to hear it: abbreviations spelled out. */
function azureReference(text) {
  return text.replace(/[A-Za-z0-9]+(?:['’\-][A-Za-z0-9]+)*/g, (tok) => (isTechnical(tok) ? spokenParts(tok).join(" ") : tok));
}

/* Longest common subsequence: map from matched index in `a` to its index in `b`. */
function lcsMatch(a, b) {
  const n = a.length, m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--)
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const pairs = new Map();
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { pairs.set(i, j); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
    else j++;
  }
  return pairs;
}

/* The sentence's units, each marked technical or not, and the index of the
   written word it comes from. */
function sentenceUnits(sentence) {
  const out = [];
  tokens(sentence).forEach((tok, w) => {
    const tech = isTechnical(tok);
    for (const u of tokenUnits(tok)) out.push({ u, tech, w, hyphen: tok.includes("-") });
  });
  return out;
}

/* The recogniser often writes as one word what the sentence writes as two
   ("multi-task" → "multitask", "multitasking"; "re-rank" → "rerank").
   Split such a heard word back into the sentence's units. */
function splitJoined(heard, target) {
  const joined = new Map();   // heard spelling → units it stands for
  for (let i = 0; i < target.length; i++) {
    for (let len = 2; len <= 3 && i + len <= target.length; len++) {
      const win = target.slice(i, i + len);
      const parts = win.map((x) => x.u);
      const c = parts.join("");
      joined.set(c, parts);
      // within one hyphenated word, a stray -ing or -ed is the recogniser's
      if (win.every((x) => x.w === win[0].w && x.hyphen)) {
        for (const suffix of ["ing", "ed"]) if (!joined.has(c + suffix)) joined.set(c + suffix, parts);
      }
    }
  }
  return heard.flatMap((h) => joined.get(h) || [h]);
}

/* Join recogniser pieces that spell a unit of the sentence: "deep fm" →
   "deepfm", "m m o e" / "mmo e" → "mmoe", "data set" → "dataset". Only for
   terms and longer words, so short words are not glued together by chance. */
function joinPieces(heard, joinable) {
  if (!joinable.size) return heard;
  const out = [];
  let i = 0;
  while (i < heard.length) {
    let joined = false;
    for (let len = Math.min(5, heard.length - i); len >= 2; len--) {
      const s = heard.slice(i, i + len).join("");
      if (joinable.has(s)) { out.push(s); i += len; joined = true; break; }
    }
    if (!joined) out.push(heard[i++]);
  }
  return out;
}

/* Which units of the sentence were said.
   Returns {n, said: Set of unit indices, lenient: Set of technical units
   counted as said because the recogniser wrote something in their place}. */
function matchSentence(sentence, heardText) {
  const target = sentenceUnits(sentence);
  const t = target.map((x) => x.u);
  const joinable = new Set(target.filter((x) => x.tech || x.u.length >= 6).map((x) => x.u));
  const heard = joinPieces(splitJoined(units(heardText), target), joinable);
  const pairs = lcsMatch(t, heard);
  const said = new Set(pairs.keys());
  const lenient = new Set();
  // A technical unit not matched: if the recogniser heard anything between the
  // matched words around it, the speaker said something there. The recogniser
  // cannot spell model names, so give it the benefit of the doubt.
  for (let i = 0; i < t.length; i++) {
    if (said.has(i) || !target[i].tech) continue;
    let p = i - 1; while (p >= 0 && !said.has(p)) p--;
    let q = i + 1; while (q < t.length && !said.has(q)) q++;
    const hp = p >= 0 ? pairs.get(p) : -1;
    const hq = q < t.length ? pairs.get(q) : heard.length;
    if (hq - hp - 1 >= 1) lenient.add(i);
  }
  for (const i of lenient) said.add(i);
  return { n: t.length, said, lenient, heard, pairs };
}

/* Words of the sentence that were not matched but have exactly one other heard
   word in their place ("metrics" heard as "matrix"): [{w: word index, word, heard}].
   These are checked by sound (/api/compare) for near misses. */
function nearCandidates(sentence, m) {
  const toks = tokens(sentence);
  const unitTok = [];                       // unit index → word index, if the word is one unit
  toks.forEach((tok, w) => { const us = tokenUnits(tok); for (const _ of us) unitTok.push(us.length === 1 ? w : -1); });
  const out = [];
  for (let i = 0; i < m.n; i++) {
    if (m.said.has(i) || unitTok[i] < 0) continue;
    let p = i - 1; while (p >= 0 && !m.said.has(p)) p--;
    let q = i + 1; while (q < m.n && !m.said.has(q)) q++;
    if (q - p - 1 !== 1) continue;          // more than one word missing here
    const hp = p >= 0 ? m.pairs.get(p) : -1;
    const hq = q < m.n ? m.pairs.get(q) : m.heard.length;
    if (hq - hp - 1 !== 1) continue;        // nothing, or several words, heard in its place
    out.push({ unit: i, w: unitTok[i], word: toks[unitTok[i]], heard: m.heard[hp + 1] });
  }
  return out;
}

/* Has the speaker got to the end of the sentence? Most words heard, including
   one of the last two. */
function reachedEnd(sentence, heardText) {
  const { n, said, heard } = matchSentence(sentence, heardText);
  if (!n || !heard.length) return false;
  return said.size >= 0.6 * n && (said.has(n - 1) || said.has(n - 2));
}

if (typeof module !== "undefined") {
  module.exports = { tokens, norm, tokenUnits, units, isTechnical, spokenParts, azureUnits, azureReference, lcsMatch, matchSentence, nearCandidates, reachedEnd };
}
