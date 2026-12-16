"use strict";

/* Reading an Azure pronunciation-assessment result (the NBest[0] JSON).
   Free of the DOM and of the Speech SDK so it can be tested with sample
   results (tests/azure_test.js). Needs match.js (tokens, tokenUnits, norm,
   azureUnits, isTechnical, lcsMatch). */

const TICKS = 1e7;            // Azure offsets and durations are in 100 ns
const PAUSE_SEC = 0.5;        // a gap between words longer than this is a pause

function pa(w) { return (w && w.PronunciationAssessment) || {}; }
function errorTypes(w, kind) {
  const f = (pa(w).Feedback || {}).Prosody || {};
  return ((f[kind] || {}).ErrorTypes || []).filter((e) => e && e !== "None");
}
function round(x) { return typeof x === "number" && !Number.isNaN(x) ? Math.round(x) : null; }

/* sentence: the reference text; detail: NBest[0]; isWord: a single-word drill. */
function analyzeAzure(sentence, detail, isWord = false) {
  const words = (detail && detail.Words) || [];
  const scores = pa(detail);
  const assessed = words.filter((w) => pa(w).ErrorType !== "Insertion");

  // the sentence's units against Azure's words, compared the same way as elsewhere;
  // an abbreviation was sent spelled out (azureReference), so it is compared letter by letter
  const toks = tokens(sentence);
  const target = [], unitTok = [];
  toks.forEach((tok, wi) => { for (const u of azureUnits(tok)) { target.push(u); unitTok.push(wi); } });
  const azUnits = [], owner = [];
  assessed.forEach((w, k) => {
    for (const u of tokenUnits(String(w.Word || "").replace(/[^A-Za-z0-9'’\-]/g, ""))) { azUnits.push(u); owner.push(k); }
  });
  const pairs = lcsMatch(target, azUnits);

  const problemUnits = new Set();
  const problems = new Set();                     // word indices shown red
  const misspoken = new Set();                    // of those, said but said wrong (not left out)
  const focus = new Map();                        // word index → {word, segments}
  for (let ti = 0; ti < target.length; ti++) {
    if (!pairs.has(ti)) { problemUnits.add(ti); problems.add(unitTok[ti]); continue; }
    const w = assessed[owner[pairs.get(ti)]];
    const p = pa(w);
    const omitted = p.ErrorType === "Omission";
    const bad = omitted || p.ErrorType === "Mispronunciation" || (p.AccuracyScore ?? 100) < 60;
    if (!bad) continue;
    problemUnits.add(ti);
    problems.add(unitTok[ti]);
    if (!omitted) misspoken.add(unitTok[ti]);
    const phonemes = (w.Phonemes || []).filter((x) => x.Phoneme);
    if (phonemes.length && !focus.has(unitTok[ti])) {
      const accs = phonemes.map((x) => pa(x).AccuracyScore ?? 100);
      const lowest = Math.min(...accs);
      focus.set(unitTok[ti], {
        word: toks[unitTok[ti]],
        // the sounds to watch: under 60, or at least the weakest one
        segments: phonemes.map((x, i) => ({ text: x.Phoneme, bad: accs[i] < 60 || (lowest < 80 && accs[i] === lowest) })),
      });
    }
  }

  // timing: pace and pauses, from the words that were said
  const timed = words.filter((w) => pa(w).ErrorType !== "Omission" && typeof w.Offset === "number" && w.Duration > 0);
  let wpm = null;
  const pauses = [];
  if (timed.length >= 3) {
    const start = timed[0].Offset, end = timed[timed.length - 1].Offset + timed[timed.length - 1].Duration;
    const minutes = (end - start) / TICKS / 60;
    if (minutes > 0) wpm = Math.round(timed.length / minutes);
    for (let i = 1; i < timed.length; i++) {
      const gap = (timed[i].Offset - (timed[i - 1].Offset + timed[i - 1].Duration)) / TICKS;
      if (gap > PAUSE_SEC) pauses.push({ before: timed[i].Word, sec: Math.round(gap * 10) / 10 });
    }
  }
  const unexpectedBreak = words.filter((w) => errorTypes(w, "Break").includes("UnexpectedBreak")).map((w) => w.Word);
  const missingBreak = words.filter((w) => errorTypes(w, "Break").includes("MissingBreak")).map((w) => w.Word);
  const monotone = words.some((w) => errorTypes(w, "Intonation").includes("Monotone"));

  return {
    score: round(isWord ? scores.AccuracyScore : scores.PronScore) ?? 0,
    accuracy: round(scores.AccuracyScore),
    fluency: isWord ? null : round(scores.FluencyScore),
    completeness: isWord ? null : round(scores.CompletenessScore),
    prosody: isWord ? null : round(scores.ProsodyScore),
    problemUnits,
    problems,
    // words worth drilling on their own: said wrong, not left out, and not an
    // abbreviation or a name with digits (said letter by letter, nothing to drill)
    problemWords: [...new Set([...misspoken].sort((a, b) => a - b)
      .filter((wi) => !isTechnical(toks[wi])).map((wi) => norm(toks[wi])))],
    focus,
    timing: { wpm, pauses, unexpectedBreak, missingBreak, monotone },
  };
}

/* What the fluency and prosody scores come from, in a line or two. */
function describeTiming(t) {
  const lines = [];
  const flu = [];
  if (t.wpm) flu.push(`语速 ${t.wpm} 词/分`);
  flu.push(t.pauses.length
    ? `停顿 ${t.pauses.length} 次（${t.pauses.slice(0, 3).map((p) => `${p.before} 前 ${p.sec} 秒`).join("，")}）`
    : "中间没有明显停顿");
  lines.push("流利度：" + flu.join(" · "));
  const pro = [];
  if (t.unexpectedBreak.length) pro.push(`不该停的地方停了（${t.unexpectedBreak.slice(0, 3).join("、")} 前）`);
  if (t.missingBreak.length) pro.push(`该停一下的地方没停（${t.missingBreak.slice(0, 3).join("、")} 前）`);
  if (t.monotone) pro.push("语调偏平，重读的词可以更突出一些");
  lines.push("语调节奏：" + (pro.length ? pro.join("；") : "没有明显问题"));
  return lines;
}

if (typeof module !== "undefined") module.exports = { analyzeAzure, describeTiming };
