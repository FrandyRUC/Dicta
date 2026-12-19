"use strict";

/* ---------- level 3: talk about a slide card (docs/UNITS.md, part 3) ----------
   After the recall cards of a "继续" round: a slide of the user's own deck and the
   part to talk about. Recording starts by itself; a few seconds of quiet ends it
   (longer before 20 s, which is usually thinking), Enter ends it too. What was
   said is transcribed in pieces while speaking; the server keeps the audio and
   the AI judge says which of the three key points came across, with at most two
   suggestions in two columns, content and language.

   Stuck: H, or 10 s without a word, shows the key points; the talk that follows
   counts as practice. Not passed on the first try: once more with the points in
   view, also practice. A try the system could not judge is practice, never a fail.

   Uses app.js (api, $, toast, fx, transcribe, makeResampler, switchView, diffHtml),
   vad.js (createVad), recall.js (createSegmenter, pcmToWav) and assess.js
   (frameLoudness, speechStats), all loaded before this file. */

const TALK = {
  minSpeechS: 20,       // the server's pass mark: spoken at least this long
  peekMs: 10000,        // no word by then: show the key points
  readS: 5,             // a countdown to look at the slide before recording
  pointsReadS: 5,       // and at the key points after H
  vad: {
    // "early" in the VAD counts from the start of the recording: about 22 s in,
    // a few seconds after the 20 s mark for someone who starts after a breath
    expectedMs: 31500,
    silenceMs: 3000,    // pause that ends it after that
    earlySilenceMs: 6000,
    noSpeechMs: 45000,  // the key points are up long before; this only ends a forgotten recording
    maxMs: 60000,
  },
};

const talk = {
  cards: [], i: 0, card: null, tryNo: 1, hint: 0, rec: null, phase: "idle",
  results: [], resolve: null, gen: 0,
};

/* Run the cards; resolves when they are done or the user leaves. */
function runTalk(cards) {
  return new Promise((resolve) => {
    Object.assign(talk, { cards, i: 0, results: [], resolve });
    switchView("talk");
    showTalkCard();
  });
}

function talkStatus(text, cls = "") {
  const el = $("talk-status");
  el.textContent = text;
  el.className = "auto-state talk-status" + (cls ? " " + cls : "");
}

function setTalkButton(label, hidden = false) {
  const b = $("btn-talk-main");
  b.innerHTML = label;
  b.hidden = hidden;
}

function showTalkCard() {
  const c = talk.cards[talk.i];
  talk.gen++;
  Object.assign(talk, { card: c, tryNo: 1, hint: 0, phase: "look" });
  const review = c.part === "review" ? " · 待复习" : "";
  $("talk-where").textContent = `第 3 关 · 讲卡片 ${c.id} · 第 ${talk.i + 1} 张 / 共 ${talk.cards.length} 张${review}`;
  $("talk-title").textContent = c.title;
  $("talk-focus").textContent = c.focus ? `这次讲：${c.focus}` : "这次讲：整页";
  $("talk-points").hidden = true;
  $("talk-points").innerHTML = c.points.map((p) => `<li>${escapeHtml(p)}</li>`).join("");
  $("talk-feedback").hidden = true;
  $("talk-feedback").innerHTML = "";
  $("talk-card").classList.remove("judged");
  $("talk-meter").hidden = true;
  $("btn-talk-hint").hidden = false;
  setTalkButton("开始讲 <kbd>⏎</kbd>");
  talkStatus("看一下这页，马上开始录音");
  const img = $("talk-slide");
  const gen = talk.gen;
  const go = () => talkCountdown(TALK.readS, gen, "看一下这页");
  img.onload = go;
  img.onerror = () => { talkStatus("这页幻灯片的图片没加载出来，看着标题讲也行", "idle"); go(); };
  img.src = `/api/cards/${encodeURIComponent(c.id)}/slide`;
}

/* The key points: shown when stuck, after the try, and on the second try. */
function showTalkPoints(marks) {
  const el = $("talk-points");
  el.innerHTML = talk.card.points.map((p, n) => {
    const cls = marks ? (marks[n] ? "hit" : "miss") : "";
    const sign = marks ? (marks[n] ? "✓ " : "✗ ") : "";
    return `<li class="${cls}">${sign}${escapeHtml(p)}</li>`;
  }).join("");
  el.hidden = false;
}

async function startTalkRecording() {
  if (talk.rec || state.view !== "talk") return;
  const gen = talk.gen;
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch (e) {
    toast("拿不到麦克风权限：" + e.message, 4000);
    talkStatus("拿不到麦克风，检查浏览器权限后按回车再试", "idle");
    talk.phase = "look";
    return;
  }
  if (gen !== talk.gen || state.view !== "talk") { stream.getTracks().forEach((t) => t.stop()); return; }
  const rec = {
    stream, chunks: [], pcm: [], pieceTexts: [], pieces: 0, gen,
    chunked: state.stt === "openai", segmenter: createSegmenter(), started: 0, firstVoice: 0, lastVoice: 0,
  };
  talk.rec = rec;
  talk.phase = "rec";
  fx.recStart();
  await sleep(160);
  rec.recorder = new MediaRecorder(stream);
  rec.recorder.ondataavailable = (e) => { if (e.data.size) rec.chunks.push(e.data); };
  rec.stopped = new Promise((resolve) => { rec.recorder.onstop = resolve; });
  rec.recorder.start();
  rec.started = performance.now();
  setTalkButton("讲完了 <kbd>⏎</kbd>");
  $("btn-talk-hint").hidden = talk.hint || talk.tryNo === 2;
  talkStatus(talk.hint || talk.tryNo === 2 ? "🎙 看着要点再讲一遍" : "🎙 用英文讲这一部分，30 秒左右。不会就按 H 看要点", "rec");
  $("talk-meter").hidden = false;
  watchTalkLevel(rec);
}

function watchTalkLevel(rec) {
  let ctx;
  try { ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch { return; }
  rec.ctx = ctx;
  const an = ctx.createAnalyser();
  an.fftSize = 1024;
  const source = ctx.createMediaStreamSource(rec.stream);
  source.connect(an);
  if (rec.chunked) {
    // raw samples for transcribing in pieces; the processor only runs when
    // connected through to the output, so a silent gain closes the loop
    const proc = ctx.createScriptProcessor(2048, 1, 1);
    const mute = ctx.createGain();
    mute.gain.value = 0;
    const toPcm = makeResampler(ctx.sampleRate);
    proc.onaudioprocess = (e) => {
      if (talk.rec !== rec) return;
      const pcm = toPcm(e.inputBuffer.getChannelData(0));
      if (pcm.length) rec.pcm.push(pcm);
    };
    source.connect(proc);
    proc.connect(mute);
    mute.connect(ctx.destination);
  }
  const vad = createVad(TALK.vad);
  const buf = new Float32Array(an.fftSize);
  let lastActive = 0;
  const tick = () => {
    if (talk.rec !== rec) return;
    an.getFloatTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    const rms = Math.sqrt(sum / buf.length);
    const now = performance.now();
    const r = vad.step(rms, now);
    if (r.loud) { if (!rec.firstVoice) rec.firstVoice = now; rec.lastVoice = now; }
    if (rec.chunked && rec.segmenter.step(!!r.loud, now) === "cut") sendTalkPiece(rec);
    if (now - lastActive > 2000 && typeof markActive === "function") { markActive(); lastActive = now; }
    $("talk-level").style.width = `${Math.min(100, rms * 600)}%`;
    const spoken = rec.firstVoice ? (rec.lastVoice - rec.firstVoice) / 1000 : 0;
    $("talk-clock").textContent = rec.firstVoice
      ? `已经讲了 ${Math.round(spoken)} 秒${spoken >= TALK.minSpeechS ? " ✓" : `（说够 ${TALK.minSpeechS} 秒）`}` : "等你开口…";
    if (!r.spoke && r.elapsed > TALK.peekMs && !talk.hint && talk.tryNo === 1) { peekTalk(); return; }
    if (r.action === "nospeech") { rec.noSpeech = true; stopTalkRecording(); return; }
    if (r.action === "stop") { stopTalkRecording(); return; }
    if (r.stopsIn !== null) talkStatus(`停顿中… ${(r.stopsIn / 1000).toFixed(1)} 秒后结束，接着讲就不会停`, "rec");
    else if (r.spoke) talkStatus("🎙 在听，讲完停几秒或者按回车", "rec");
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

/* What was said since the last pause goes off to be transcribed now. */
function sendTalkPiece(rec, trimMs = 0) {
  const pcm = rec.pcm.splice(0);
  let drop = Math.floor((trimMs / 1000) * 16000);
  while (drop > 0 && pcm.length) {
    const last = pcm[pcm.length - 1];
    if (last.length <= drop) { drop -= last.length; pcm.pop(); }
    else { pcm[pcm.length - 1] = last.subarray(0, last.length - drop); drop = 0; }
  }
  if (!pcm.length) return;
  rec.pieces++;
  rec.pieceTexts.push(transcribe(new Blob([pcmToWav(pcm, 16000)], { type: "audio/wav" }), talk.card.points.join(" ")));
}

function closeTalkRec(rec) {
  if (rec.recorder && rec.recorder.state !== "inactive") rec.recorder.stop();
  rec.stream.getTracks().forEach((t) => t.stop());
  if (rec.ctx) rec.ctx.close().catch(() => {});
  if (talk.rec === rec) talk.rec = null;
  $("talk-meter").hidden = true;
}

/* Look first, then record: a countdown (Enter starts at once). */
async function talkCountdown(seconds, gen, what) {
  const live = () => talk.gen === gen && talk.phase === "look" && state.view === "talk" && !talk.rec;
  if (!live()) return;
  const ok = await countdown(seconds, $("talk-count"), live,
    (n) => talkStatus(`${what}，${n} 秒后开始录音（回车马上开始）`, "listen"));
  if (ok) startTalkRecording();
}

/* Stuck: show the key points; the recording so far is dropped and a new one
   starts. What follows counts as practice, not a pass. */
function peekTalk() {
  if (state.view !== "talk" || talk.hint || talk.tryNo === 2 || !["look", "rec"].includes(talk.phase)) return;
  talk.hint = 1;
  talk.gen++;                       // a countdown under way stops; a new one starts below
  if (talk.rec) closeTalkRec(talk.rec);
  showTalkPoints();
  $("btn-talk-hint").hidden = true;
  talk.phase = "look";
  talkCountdown(TALK.pointsReadS, talk.gen, "看一下要点，这一遍算练过");
}

async function stopTalkRecording() {
  const rec = talk.rec;
  if (!rec) return;
  const stoppedAt = performance.now();
  const answerS = (stoppedAt - rec.started) / 1000;
  closeTalkRec(rec);
  talk.phase = "judging";
  setTalkButton("", true);
  $("btn-talk-hint").hidden = true;
  await rec.stopped;
  if (rec.gen !== talk.gen) return;
  if (rec.noSpeech || !rec.firstVoice) {
    talk.phase = "look";
    setTalkButton("开始讲 <kbd>⏎</kbd>");
    talkStatus("没听到声音。准备好了按回车再开始", "idle");
    return;
  }
  if (rec.chunked) {
    // the last piece, without the pause that ended it
    const quiet = Math.max(0, stoppedAt - rec.lastVoice - 300);
    if (rec.segmenter.speechMs() > 150 || !rec.pieces) sendTalkPiece(rec, quiet);
  }
  if (typeof addSpeech === "function") addSpeech(Math.min(60000, rec.lastVoice - rec.firstVoice));
  talkStatus("正在听你讲了什么…", "busy");
  const blob = new Blob(rec.chunks, { type: rec.recorder.mimeType || "audio/webm" });
  let stats = {};
  try { stats = speechStats(await frameLoudness(blob)); } catch (e) { console.warn("could not measure pauses:", e); }
  let transcript = "";
  if (rec.chunked) {
    const texts = await Promise.all(rec.pieceTexts);
    // a piece that failed: the server transcribes the whole recording instead
    if (texts.every((t) => t !== null)) transcript = texts.map((t) => t.trim()).filter(Boolean).join(" ");
  }
  const textMs = performance.now() - stoppedAt;
  talkStatus("正在判断…（长一点的回答要几秒）", "busy");
  const form = new FormData();
  form.append("kind", "talk");
  form.append("ref", talk.card.id);
  form.append("try_no", String(talk.tryNo));
  form.append("hint", String(talk.hint));
  form.append("answer_s", answerS.toFixed(1));
  for (const [k, v] of Object.entries(stats)) if (v !== null && v !== undefined) form.append(k, String(v));
  if (transcript) form.append("transcript", transcript);
  form.append("audio", blob, "talk");
  let res;
  try {
    const r = await fetch("/api/answer-attempts", { method: "POST", body: form });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `HTTP ${r.status}`);
    res = await r.json();
  } catch (e) {
    res = { passed: null, judge: null, error: "没保存上：" + e.message, transcript };
  }
  if (rec.gen !== talk.gen) return;
  const totalMs = performance.now() - stoppedAt;
  if (typeof reportClient === "function") {
    reportClient("score_timing", talk.card.id, `讲卡片：停止后 ${(textMs / 1000).toFixed(2)} 秒出文字，` +
      `${(totalMs / 1000).toFixed(2)} 秒出结果，转写 ${rec.pieces} 段边说边传`);
  }
  afterTalk(res, stats, { textMs, totalMs });
}

function talkColumn(title, items) {
  if (!items.length) return "";
  return `<div class="talk-col"><h4>${title}</h4>${items.join("")}</div>`;
}

function renderTalkFeedback(res, stats, timing) {
  const J = res.judge;
  const passed = res.passed;
  const practice = talk.tryNo === 2 || talk.hint;
  const verdict = passed ? ["pass", "过关 ✓"]
    : passed === null ? ["again", `这次没判断（${escapeHtml(res.error || "出了点问题")}），算练过`]
    : practice ? ["again", "这一遍算练过"]
    : ["again", "还没过，看一下差在哪"];
  const parts = [`<div class="recall-verdict ${verdict[0]}">${verdict[1]}</div>`];
  if (J) showTalkPoints(J.points);
  else showTalkPoints();
  const content = [], language = [];
  if (J) {
    const n = J.points.reduce((a, b) => a + b, 0);
    const why = [];
    if (n < res.min_points) why.push(`要点讲到 ${n} 条（要 ${res.min_points} 条）`);
    if ((stats.speech_s || 0) < res.min_speech_s) why.push(`讲了 ${Math.round(stats.speech_s || 0)} 秒（要 ${res.min_speech_s} 秒）`);
    if (!passed && !practice && why.length) parts.push(`<p class="talk-why">${why.join("，")}</p>`);
    if (J.content_note) content.push(`<p class="talk-note">${escapeHtml(J.content_note)}</p>`);
    for (const s of J.suggestions) {
      const why = s.why ? `<p class="talk-tip">${escapeHtml(s.why)}</p>` : "";
      if (s.column === "language" && s.said) {
        language.push(`<div class="fb-row"><span class="fb-label">你说的</span><span class="fb-said">${diffHtml(s.said, s.better)}</span></div>` +
          `<div class="fb-row"><span class="fb-label">改好的</span><span class="fb-better">${escapeHtml(s.better)}</span></div>${why}`);
      } else if (s.column === "language") {
        language.push(`<div class="fb-row"><span class="fb-label">可以说</span><span class="fb-better">${escapeHtml(s.better)}</span></div>${why}`);
      } else {
        content.push(`<div class="fb-row"><span class="fb-label">可以说</span><span class="fb-better">${escapeHtml(s.better)}</span></div>${why}`);
      }
    }
    if (!language.length) language.push(`<p class="talk-note">没有要特别改的地方 ✓</p>`);
  }
  if (J) parts.push(`<div class="talk-cols">${talkColumn("内容", content)}${talkColumn("语言", language)}</div>`);
  if (res.transcript && state.showHeard) parts.push(`<details class="talk-said"><summary>识别到的原话</summary><p>${escapeHtml(res.transcript)}</p></details>`);
  const ref = [];
  if (stats.speech_s) ref.push(`讲了 ${Math.round(stats.speech_s)} 秒`);
  if (stats.speech_s && res.transcript) ref.push(`每分钟 ${Math.round(res.transcript.split(/\s+/).length / (stats.speech_s / 60))} 词`);
  if (stats.long_pauses !== undefined) ref.push(`2 秒以上的停顿 ${stats.long_pauses} 次`);
  ref.push(`说完 ${(timing.totalMs / 1000).toFixed(1)} 秒出结果` + (J && J.ms ? `（判断 ${(J.ms / 1000).toFixed(1)} 秒）` : ""));
  parts.push(`<p class="recall-ref">${ref.join(" · ")}</p>`);
  $("talk-feedback").innerHTML = parts.join("");
  $("talk-feedback").hidden = false;
  $("talk-card").classList.add("judged");      // the slide steps back so the feedback is in view
}

function afterTalk(res, stats, timing) {
  renderTalkFeedback(res, stats, timing);
  if (res.passed) { fx.pass(); celebrate("过关 ✓"); }
  const again = res.passed === false && talk.tryNo === 1 && !talk.hint;
  if (talk.tryNo === 1) talk.results.push({ id: talk.card.id, passed: !!res.passed });
  talk.phase = again ? "again" : "done";
  if (again) {
    setTalkButton("看着要点再讲一遍 <kbd>⏎</kbd>");
    talkStatus("看完反馈，按回车看着要点再讲一遍（这一遍算练过）", "again");
  } else {
    setTalkButton(talk.i + 1 < talk.cards.length ? "下一张 <kbd>⏎</kbd>" : "讲完了，回去 <kbd>⏎</kbd>");
    talkStatus(res.passed ? "过关 ✓ 按回车继续" : "按回车继续", res.passed ? "pass" : "");
  }
}

/* Enter, or the big button: start, finish, say it again, or move on. */
function talkMain() {
  if (state.view !== "talk") return;
  if (talk.phase === "look") {
    if (state.countdown) { state.countdown.skip = true; return; }
    talk.gen++;
    startTalkRecording();
    return;
  }
  if (talk.phase === "rec") { stopTalkRecording(); return; }
  if (talk.phase === "again") {
    talk.tryNo = 2;
    talk.gen++;
    $("talk-feedback").hidden = true;
    $("talk-card").classList.remove("judged");
    showTalkPoints();
    talk.phase = "look";
    startTalkRecording();
    return;
  }
  if (talk.phase === "done") {
    talk.i++;
    if (talk.i < talk.cards.length) showTalkCard();
    else finishTalk();
  }
}

function finishTalk() {
  const passed = talk.results.filter((r) => r.passed).length;
  if (talk.results.length) toast(`讲卡片：过了 ${passed} / ${talk.results.length} 张`, 3000);
  endTalk();
}

function endTalk() {
  talk.gen++;
  if (talk.rec) closeTalkRec(talk.rec);
  talk.phase = "idle";
  const resolve = talk.resolve;
  talk.resolve = null;
  if (resolve) resolve(talk.results);
}

/* Leaving the view (a tab, Esc) drops a recording in progress. */
function cancelTalk() {
  if (talk.phase !== "idle") endTalk();
}

function wireTalk() {
  $("btn-talk-main").addEventListener("click", talkMain);
  $("btn-talk-hint").addEventListener("click", peekTalk);
  $("btn-talk-leave").addEventListener("click", () => { cancelTalk(); });
  document.addEventListener("keydown", (e) => {
    if (state.view !== "talk" || e.target.closest("select, input, textarea") || e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === "enter") { e.preventDefault(); talkMain(); }
    else if (k === "h") peekTalk();
    else if (k === "escape") cancelTalk();
  });
}

if (typeof document !== "undefined") document.addEventListener("DOMContentLoaded", wireTalk);


/* ---------- level 4: one full answer, as a single-question loop (docs/UNITS.md, parts 3 and 4) ----------
   The question is played, not shown; recording starts when it ends. Before the first
   word: Space plays it again (the recording so far is dropped), T shows its text, H a
   hint (then the answer is practice). A long pause ends the answer (longer before 60 s,
   which is usually thinking); Enter ends it too.

   The loop: answer → the content in one sentence and at most two marks on the English →
   repair: each marked sentence shadowed and said from its Chinese (repair.js, UNITS
   section 44) → answer the same question again (only the marks are checked; the first
   answer's length is the one to beat) → back in a few days, cold (the server schedules
   it). A retest also checks the marks from last time. S skips to the next question
   offered. A slide card (UNITS section 45) shows its slide; its points are the hint. */

const ANS = {
  minSpeechS: 60,
  vad: {
    expectedMs: 86000,     // "early" (a long pause is thinking) until about 60 s in
    silenceMs: 5000,
    earlySilenceMs: 8000,
    noSpeechMs: 45000,     // the longest wait before the first word
    maxMs: 180000,
  },
};

const ans = {
  list: [], i: 0, q: null, tryNo: 1, hint: 0, listens: 0, textShown: 0, rec: null, phase: "idle",
  first: null, results: [], resolve: null, gen: 0, left: false,
};

/* Answer one of the questions offered; resolves when done or left. */
function runAnswers(list) {
  return new Promise((resolve) => {
    Object.assign(ans, { list, i: 0, results: [], resolve, left: false });
    switchView("answer");
    showAnswerQuestion();
  });
}

function ansStatus(text, cls = "") {
  const el = $("ans-status");
  el.textContent = text;
  el.className = "auto-state talk-status" + (cls ? " " + cls : "");
}

function ansButtons({ main = "", replay = false, text = false, hint = false, skip = false }) {
  const b = $("btn-ans-main");
  b.innerHTML = main;
  b.hidden = !main;
  $("btn-ans-replay").hidden = !replay;
  $("btn-ans-text").hidden = !text || ans.textShown;
  $("btn-ans-hint").hidden = !hint || ans.hint;
  $("btn-ans-skip").hidden = !skip || ans.i + 1 >= ans.list.length;
}

const ANS_KIND = { behavioural: "行为面试题", design: "系统设计题", card: "讲卡片" };

function showAnswerQuestion() {
  const q = ans.list[ans.i];
  ans.gen++;
  Object.assign(ans, { q, tryNo: 1, hint: 0, listens: 0, textShown: 0, first: null, phase: "listen" });
  $("btn-ans-skip").innerHTML = "换一道 <kbd>S</kbd>";
  const part = q.part === "retest" ? " · 复测（这道题以前答过，什么都不看再答一次）" : "";
  $("ans-where").textContent = `完整回答 · ${ANS_KIND[q.kind] || ""} ${q.id}${part}`;
  const slide = q.kind === "card" && q.slide_url;
  $("ans-slide").hidden = !slide;
  if (slide) {
    $("ans-slide-img").src = q.slide_url;
    $("ans-slide-focus").textContent = "这次讲：" + q.title + (q.focus ? ` — ${q.focus}` : "");
  }
  $("ans-repair").hidden = true;
  showAnswerText(false);
  $("ans-hint").hidden = true;
  $("ans-hint").innerHTML = q.hint.map((h) => `<li>${escapeHtml(h)}</li>`).join("");
  $("ans-feedback").hidden = true;
  $("ans-feedback").innerHTML = "";
  $("ans-meter").hidden = true;
  playQuestion();
}

function showAnswerText(on) {
  const el = $("ans-question");
  el.textContent = on ? ans.q.text : "题目只放声音，像真实面试一样听。实在没听懂按 T 看文字";
  el.classList.toggle("hidden-text", !on);
}

/* Play the question, then record. A recording before the first word is dropped. */
async function playQuestion() {
  if (state.view !== "answer") return;
  const gen = ++ans.gen;
  if (ans.rec) closeAnsRec(ans.rec);
  ans.phase = "listen";
  ans.listens++;
  ansButtons({});
  ansStatus("🔊 听题…", "listen");
  const r = await speak(ans.q.text, "sentence");
  if (gen !== ans.gen || state.view !== "answer") return;
  if (r === "failed") toast("题目没放出来，按 T 看文字也行", 3000);
  startAnsRecording();
}

async function startAnsRecording() {
  if (ans.rec || state.view !== "answer") return;
  const gen = ans.gen;
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch (e) {
    toast("拿不到麦克风权限：" + e.message, 4000);
    ansStatus("拿不到麦克风，检查浏览器权限后按回车再试", "idle");
    ans.phase = "look";
    ansButtons({ main: "开始答 <kbd>⏎</kbd>", replay: true, text: true });
    return;
  }
  if (gen !== ans.gen || state.view !== "answer") { stream.getTracks().forEach((t) => t.stop()); return; }
  const rec = {
    stream, chunks: [], pcm: [], pieceTexts: [], pieces: 0, gen,
    chunked: state.stt === "openai", segmenter: createSegmenter(), started: 0, firstVoice: 0, lastVoice: 0,
  };
  ans.rec = rec;
  ans.phase = "rec";
  fx.recStart();
  await sleep(160);
  rec.recorder = new MediaRecorder(stream);
  rec.recorder.ondataavailable = (e) => { if (e.data.size) rec.chunks.push(e.data); };
  rec.stopped = new Promise((resolve) => { rec.recorder.onstop = resolve; });
  rec.recorder.start();
  rec.started = performance.now();
  const redo = ans.tryNo === 2;
  ansButtons({ main: "答完了 <kbd>⏎</kbd>", replay: !redo, text: !redo, hint: !redo, skip: !redo });
  ansStatus(redo ? "🎙 再答一遍，把刚才那两处改过来" : "🎙 用英文回答，1–2 分钟。想一会儿再开口也正常", "rec");
  $("ans-meter").hidden = false;
  watchAnsLevel(rec);
}

function watchAnsLevel(rec) {
  let ctx;
  try { ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch { return; }
  rec.ctx = ctx;
  const an = ctx.createAnalyser();
  an.fftSize = 1024;
  const source = ctx.createMediaStreamSource(rec.stream);
  source.connect(an);
  if (rec.chunked) {
    const proc = ctx.createScriptProcessor(2048, 1, 1);
    const mute = ctx.createGain();
    mute.gain.value = 0;
    const toPcm = makeResampler(ctx.sampleRate);
    proc.onaudioprocess = (e) => {
      if (ans.rec !== rec) return;
      const pcm = toPcm(e.inputBuffer.getChannelData(0));
      if (pcm.length) rec.pcm.push(pcm);
    };
    source.connect(proc);
    proc.connect(mute);
    mute.connect(ctx.destination);
  }
  const vad = createVad(ANS.vad);
  const buf = new Float32Array(an.fftSize);
  let lastActive = 0;
  const target = ans.tryNo === 2 && ans.first && ans.first.speech_s ? ans.first.speech_s : 0;
  const tick = () => {
    if (ans.rec !== rec) return;
    an.getFloatTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    const rms = Math.sqrt(sum / buf.length);
    const now = performance.now();
    const r = vad.step(rms, now);
    if (r.loud) {
      if (!rec.firstVoice) {
        rec.firstVoice = now;
        // once speaking: no replay (it would be recorded), no skipping
        $("btn-ans-replay").hidden = true;
        $("btn-ans-skip").hidden = true;
      }
      rec.lastVoice = now;
    }
    if (rec.chunked && rec.segmenter.step(!!r.loud, now) === "cut") sendAnsPiece(rec);
    if (now - lastActive > 2000 && typeof markActive === "function") { markActive(); lastActive = now; }
    $("ans-level").style.width = `${Math.min(100, rms * 600)}%`;
    const spoken = rec.firstVoice ? (rec.lastVoice - rec.firstVoice) / 1000 : 0;
    let clock = "等你开口…";
    if (rec.firstVoice) {
      clock = `已经说了 ${Math.round(spoken)} 秒`;
      if (target) clock += `（第一遍 ${Math.round(target)} 秒，不比它长就好）`;
      else clock += spoken >= ANS.minSpeechS ? " ✓" : `（说够 ${ANS.minSpeechS} 秒）`;
    }
    $("ans-clock").textContent = clock;
    if (r.action === "nospeech") { rec.noSpeech = true; stopAnsRecording(); return; }
    if (r.action === "stop") { stopAnsRecording(); return; }
    if (r.stopsIn !== null) ansStatus(`停顿中… ${(r.stopsIn / 1000).toFixed(1)} 秒后结束，接着说就不会停`, "rec");
    else if (r.spoke) ansStatus("🎙 在听，说完停几秒或者按回车", "rec");
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

function sendAnsPiece(rec, trimMs = 0) {
  const pcm = rec.pcm.splice(0);
  let drop = Math.floor((trimMs / 1000) * 16000);
  while (drop > 0 && pcm.length) {
    const last = pcm[pcm.length - 1];
    if (last.length <= drop) { drop -= last.length; pcm.pop(); }
    else { pcm[pcm.length - 1] = last.subarray(0, last.length - drop); drop = 0; }
  }
  if (!pcm.length) return;
  rec.pieces++;
  rec.pieceTexts.push(transcribe(new Blob([pcmToWav(pcm, 16000)], { type: "audio/wav" }),
    [ans.q.text, ...ans.q.points].join(" ")));
}

function closeAnsRec(rec) {
  if (rec.recorder && rec.recorder.state !== "inactive") rec.recorder.stop();
  rec.stream.getTracks().forEach((t) => t.stop());
  if (rec.ctx) rec.ctx.close().catch(() => {});
  if (ans.rec === rec) ans.rec = null;
  $("ans-meter").hidden = true;
}

async function stopAnsRecording() {
  const rec = ans.rec;
  if (!rec) return;
  const stoppedAt = performance.now();
  const answerS = (stoppedAt - rec.started) / 1000;
  closeAnsRec(rec);
  ans.phase = "judging";
  ansButtons({});
  await rec.stopped;
  if (rec.gen !== ans.gen) return;
  if (rec.noSpeech || !rec.firstVoice) {
    ans.phase = "look";
    ansButtons({ main: "开始答 <kbd>⏎</kbd>", replay: ans.tryNo === 1, text: ans.tryNo === 1, skip: ans.tryNo === 1 });
    ansStatus("没听到声音。准备好了按回车开始，空格重听", "idle");
    return;
  }
  if (rec.chunked) {
    const quiet = Math.max(0, stoppedAt - rec.lastVoice - 300);
    if (rec.segmenter.speechMs() > 150 || !rec.pieces) sendAnsPiece(rec, quiet);
  }
  if (typeof addSpeech === "function") addSpeech(Math.min(180000, rec.lastVoice - rec.firstVoice));
  ansStatus("正在听你说了什么…", "busy");
  const blob = new Blob(rec.chunks, { type: rec.recorder.mimeType || "audio/webm" });
  let stats = {};
  try { stats = speechStats(await frameLoudness(blob)); } catch (e) { console.warn("could not measure pauses:", e); }
  let transcript = "";
  if (rec.chunked) {
    const texts = await Promise.all(rec.pieceTexts);
    if (texts.every((t) => t !== null)) transcript = texts.map((t) => t.trim()).filter(Boolean).join(" ");
  }
  ansStatus("正在判断…（长回答要十几秒）", "busy");
  const form = new FormData();
  form.append("kind", "answer");
  form.append("ref", ans.q.id);
  form.append("try_no", String(ans.tryNo));
  form.append("hint", String(ans.hint));
  form.append("listens", String(ans.listens));
  form.append("text_shown", ans.textShown ? "1" : "0");
  form.append("answer_s", answerS.toFixed(1));
  for (const [k, v] of Object.entries(stats)) if (v !== null && v !== undefined) form.append(k, String(v));
  if (transcript) form.append("transcript", transcript);
  form.append("audio", blob, "answer");
  let res;
  try {
    const r = await fetch("/api/answer-attempts", { method: "POST", body: form });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `HTTP ${r.status}`);
    res = await r.json();
  } catch (e) {
    res = { passed: null, judge: null, error: "没保存上：" + e.message, transcript, marks: [] };
  }
  if (rec.gen !== ans.gen) return;
  const totalMs = performance.now() - stoppedAt;
  if (typeof reportClient === "function") {
    reportClient("score_timing", ans.q.id, `完整回答第 ${ans.tryNo} 遍：停止后 ${(totalMs / 1000).toFixed(2)} 秒出结果，转写 ${rec.pieces} 段边说边传`);
  }
  if (ans.tryNo === 1) afterFirstAnswer(res, stats, totalMs);
  else afterRedo(res, stats, totalMs);
}

function marksList(marks, fixed) {
  return `<ul class="ans-marks">${marks.map((m, n) => {
    const ok = fixed[n];
    return `<li class="${ok ? "hit" : "miss"}">${ok ? "✓" : "✗"} ${escapeHtml(m.better)}</li>`;
  }).join("")}</ul>`;
}

/* Everything that was said; with a corrected version, every change marked on it and the
   corrected version to read and listen to. */
function fullAnswer(said, corrected) {
  if (!corrected || !hasChanges(said, corrected)) {
    const note = corrected ? `<p class="talk-note">整段没有要改的地方 ✓</p>` : "";
    return `<div class="ans-full"><div class="ans-full-head">你说的（全文）</div><p class="ans-full-text">${escapeHtml(said)}</p>${note}</div>`;
  }
  return `<div class="ans-full">
    <div class="ans-full-head">你说的（全文，删掉的划线，加上的标绿）</div>
    <p class="ans-full-text">${diffHtml(said, corrected)}</p>
    <div class="ans-full-head">改好的全文 ${playButton(corrected)}</div>
    <p class="ans-full-text fb-better">${escapeHtml(corrected)}</p>
  </div>`;
}

function playButton(text) {
  return `<button class="btn small ans-play" data-say="${escapeHtml(text)}" title="听一下">🔊</button>`;
}

function refLine(stats, res, extra = []) {
  const ref = [];
  if (stats.speech_s) ref.push(`说了 ${Math.round(stats.speech_s)} 秒`);
  if (stats.speech_s && res.transcript) ref.push(`每分钟 ${Math.round(res.transcript.split(/\s+/).length / (stats.speech_s / 60))} 词`);
  if (stats.long_pauses !== undefined) ref.push(`2 秒以上的停顿 ${stats.long_pauses} 次`);
  return `<p class="recall-ref">${[...ref, ...extra].join(" · ")}</p>`;
}

function afterFirstAnswer(res, stats, totalMs) {
  const J = res.judge;
  ans.first = { speech_s: stats.speech_s || 0, long_pauses: stats.long_pauses, marks: J ? J.suggestions : [] };
  const verdict = res.passed ? ["pass", "过关 ✓"]
    : res.passed === null ? ["again", `这次没判断（${escapeHtml(res.error || "出了点问题")}），算练过`]
    : ans.hint ? ["again", "看了提示，这一遍算练过"]
    : ["again", "还没过，看一下差在哪"];
  const parts = [`<div class="recall-verdict ${verdict[0]}">${verdict[1]}</div>`];
  if (J) {
    if (res.marks && res.marks.length) {
      const n = J.fixed.reduce((a, b) => a + b, 0);
      parts.push(`<p class="talk-why">上次标的 ${res.marks.length} 处，这次说对了 ${n} 处：</p>${marksList(res.marks, J.fixed)}`);
    }
    const why = [];
    if (!res.passed && !ans.hint) {
      if (!J.content_ok) why.push("内容还没答到位");
      if ((stats.speech_s || 0) < res.min_speech_s) why.push(`说了 ${Math.round(stats.speech_s || 0)} 秒（要 ${res.min_speech_s} 秒）`);
    }
    if (why.length) parts.push(`<p class="talk-why">${why.join("，")}</p>`);
    const content = [];
    if (J.content_note) content.push(`<p class="talk-note">${escapeHtml(J.content_note)}</p>`);
    if (J.points && J.points.length) {
      content.push(`<ul class="talk-points">${ans.q.points.map((p, n) =>
        `<li class="${J.points[n] ? "hit" : "miss"}">${J.points[n] ? "✓" : "✗"} ${escapeHtml(p)}</li>`).join("")}</ul>`);
    }
    if (J.overall) parts.push(`<p class="ans-overall"><b>整体：</b>${escapeHtml(J.overall)}</p>`);
    if (res.transcript) parts.push(fullAnswer(res.transcript, J.corrected));
    const language = J.suggestions.map((s) => {
      const said = s.said ? `<div class="fb-row"><span class="fb-label">你说的</span><span class="fb-said">${diffHtml(s.said, s.better)}</span></div>` : "";
      const why = s.why ? `<p class="talk-tip">${escapeHtml(s.why)}</p>` : "";
      return `${said}<div class="fb-row"><span class="fb-label">改好的</span><span class="fb-better">${escapeHtml(s.better)}${playButton(s.better)}</span></div>${why}`;
    });
    if (!language.length) language.push(`<p class="talk-note">没有要特别改的地方 ✓</p>`);
    parts.push(`<div class="talk-cols">${talkColumn("内容", content)}${talkColumn("语言 · 重答时重点改这两处", language)}</div>`);
  } else if (res.transcript) {
    parts.push(fullAnswer(res.transcript, ""));
  }
  const extra = [];
  if (ans.listens > 1) extra.push(`听了 ${ans.listens} 遍题`);
  if (ans.textShown) extra.push("看了题目文字");
  extra.push(`说完 ${(totalMs / 1000).toFixed(1)} 秒出结果`);
  parts.push(refLine(stats, res, extra));
  $("ans-feedback").innerHTML = parts.join("");
  $("ans-feedback").hidden = false;
  $("ans-hint").hidden = true;
  // Speak one priority correction; keep the full transcript and detailed marks on screen.
  if (res.spoken_feedback) speak(res.spoken_feedback, "sentence");
  if (res.passed) { fx.pass(); celebrate("过关 ✓"); }
  ans.results.push({ id: ans.q.id, kind: ans.q.kind, passed: !!res.passed,
    marks: J ? J.suggestions.map((m) => ({ said: m.said, better: m.better })) : [], fixed: null });
  // the loop: repair the marked sentences, then answer again, unless it passed with
  // nothing to change, or could not be judged
  const redo = J && (J.suggestions.length || !res.passed);
  if (redo && J.suggestions.length && typeof runRepair === "function") {
    ans.phase = "fix";
    ans.marks = J.suggestions;
    ansButtons({ main: "修这两句 <kbd>⏎</kbd>" });
    ansStatus(`看完反馈，按回车把标出来的 ${J.suggestions.length} 句练一下：先跟读，再看中文说英文`, "again");
  } else if (redo) {
    ans.phase = "repair";
    ansButtons({ main: "重答这道题 <kbd>⏎</kbd>" });
    ansStatus("看完反馈，按回车重答同一道题", "again");
  } else {
    ans.phase = "done";
    ansButtons({ main: "继续 <kbd>⏎</kbd>" });
    ansStatus(res.passed ? "过关 ✓ 按回车继续" : "按回车继续", res.passed ? "pass" : "");
  }
}

function afterRedo(res, stats, totalMs) {
  const J = res.judge;
  const marks = res.marks || [];
  const parts = [];
  if (!J) {
    parts.push(`<div class="recall-verdict again">这次没判断（${escapeHtml(res.error || "出了点问题")}），算练过</div>`);
  } else if (marks.length) {
    const n = J.fixed.reduce((a, b) => a + b, 0);
    const last = ans.results[ans.results.length - 1];
    if (last && last.id === ans.q.id) last.fixed = J.fixed;
    const all = n === marks.length;
    parts.push(`<div class="recall-verdict ${all ? "pass" : "again"}">刚才那 ${marks.length} 处，改过来 ${n} 处${all ? " ✓" : ""}</div>`);
    parts.push(marksList(marks, J.fixed));
    if (J.note) parts.push(`<p class="talk-note">${escapeHtml(J.note)}</p>`);
    if (all) fx.pass();
  } else {
    parts.push(`<div class="recall-verdict pass">又答了一遍 ✓</div>`);
  }
  const cmp = [];
  const a = ans.first ? ans.first.speech_s : 0, b = stats.speech_s || 0;
  if (a && b) cmp.push(`第一遍 ${Math.round(a)} 秒，这一遍 ${Math.round(b)} 秒${b <= a ? " ✓" : ""}`);
  if (ans.first && ans.first.long_pauses !== undefined && stats.long_pauses !== undefined) {
    cmp.push(`长停顿 ${ans.first.long_pauses} → ${stats.long_pauses} 次${stats.long_pauses <= ans.first.long_pauses ? " ✓" : ""}`);
  }
  if (cmp.length) parts.push(`<p class="ans-compare">${cmp.join(" · ")}</p>`);
  if (res.transcript) parts.push(fullAnswer(res.transcript, ""));
  parts.push(`<p class="talk-tip">过几天这道题会回来，到时候什么都不看再答一次，那次才看出真正学会了多少。</p>`);
  $("ans-feedback").innerHTML = parts.join("");
  $("ans-feedback").hidden = false;
  ans.phase = "done";
  ansButtons({ main: "继续 <kbd>⏎</kbd>" });
  ansStatus("按回车继续", "");
}

/* Enter, or the big button. */
function ansMain() {
  if (state.view !== "answer") return;
  if (ans.phase === "look") { ans.gen++; startAnsRecording(); return; }
  if (ans.phase === "rec") { stopAnsRecording(); return; }
  if (ans.phase === "fixing") { repairMain(); return; }
  if (ans.phase === "fix") {
    stopSpeech();
    ans.phase = "fixing";
    const gen = ans.gen;
    $("ans-feedback").hidden = true;
    runRepair(ans.marks || []).then(() => {
      if (gen !== ans.gen || state.view !== "answer") return;
      $("ans-feedback").hidden = false;
      ans.phase = "repair";
      ansButtons({ main: "重答这道题 <kbd>⏎</kbd>" });
      ansStatus("修完了。按回车不看文字重答同一道题，把那两处说对", "again");
    });
    return;
  }
  if (ans.phase === "repair") {
    stopSpeech();
    ans.tryNo = 2;
    ans.gen++;
    showAnswerText(true);
    ans.phase = "look";
    startAnsRecording();
    return;
  }
  if (ans.phase === "done") endAnswer();
}

function ansReplay() {
  if (state.view !== "answer" || ans.tryNo !== 1) return;
  if (ans.phase === "rec" && ans.rec && ans.rec.firstVoice) return;   // already answering
  if (!["rec", "look"].includes(ans.phase)) return;
  playQuestion();
}

function ansShowText() {
  if (state.view !== "answer" || ans.tryNo !== 1 || ans.textShown || !["rec", "look", "listen"].includes(ans.phase)) return;
  ans.textShown = 1;
  showAnswerText(true);
  $("btn-ans-text").hidden = true;
}

function ansHint() {
  if (state.view !== "answer" || ans.tryNo !== 1 || ans.hint || !["rec", "look", "listen"].includes(ans.phase)) return;
  ans.hint = 1;
  $("ans-hint").hidden = false;
  $("btn-ans-hint").hidden = true;
  toast("看了提示，这一遍算练过", 2000);
}

function ansSkip() {
  if (state.view !== "answer" || ans.tryNo !== 1 || ans.i + 1 >= ans.list.length) return;
  if (!["rec", "look", "listen"].includes(ans.phase) || (ans.rec && ans.rec.firstVoice)) return;
  stopSpeech();
  if (ans.rec) closeAnsRec(ans.rec);
  ans.i++;
  showAnswerQuestion();
}

function endAnswer() {
  ans.gen++;
  stopSpeech();
  if (ans.rec) closeAnsRec(ans.rec);
  ans.phase = "idle";
  const resolve = ans.resolve;
  ans.resolve = null;
  if (resolve) resolve(ans.results);
}

function cancelAnswer() {
  if (typeof cancelRepair === "function") cancelRepair();
  if (ans.phase !== "idle") { ans.left = true; endAnswer(); }
}

function wireAnswer() {
  $("btn-ans-main").addEventListener("click", () => quick.active ? quickClick("btn-ans-main") : ansMain());
  $("btn-ans-replay").addEventListener("click", () => quick.active ? quickClick("btn-ans-replay") : ansReplay());
  $("btn-ans-text").addEventListener("click", () => quick.active ? quickClick("btn-ans-text") : ansShowText());
  $("btn-ans-hint").addEventListener("click", ansHint);
  $("btn-ans-skip").addEventListener("click", () => quick.active ? quickClick("btn-ans-skip") : ansSkip());
  $("btn-ans-leave").addEventListener("click", () => { if (quick.active) quickClick("btn-ans-leave"); else cancelAnswer(); });
  $("ans-feedback").addEventListener("click", (e) => {
    const b = e.target.closest("[data-say]");
    if (b) speak(b.dataset.say, "sentence");
  });
  document.addEventListener("keydown", (e) => {
    if (state.view !== "answer" || e.target.closest("select, input, textarea") || e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (quick.active) {
      if (k === "enter") { e.preventDefault(); quickClick("btn-ans-main"); }
      else if (k === " ") { e.preventDefault(); quickClick("btn-ans-replay"); }
      else if (k === "t") quickClick("btn-ans-text");
      else if (k === "s") quickClick("btn-ans-skip");
      else if (k === "escape") quickClick("btn-ans-leave");
      return;
    }
    if (k === "enter") { e.preventDefault(); ansMain(); }
    else if (k === " ") { e.preventDefault(); ansReplay(); }
    else if (k === "t") ansShowText();
    else if (k === "h") ansHint();
    else if (k === "s") ansSkip();
    else if (k === "escape") cancelAnswer();
  });
}

/* ---------- Part 1: quick questions (docs/UNITS.md, sections 38 and 52) ----------
   Four short questions on one topic. Each is played, recorded, and the next one is
   played as soon as the answer ends: transcription and judging run in the background,
   and the page waits once, after the last answer. The end of an answer is found the
   same way as in Part 2 (the detector follows the room's noise). Feedback is one line
   per question, with the full text folded away, and at most two marks for the group;
   only the questions with a mark or a miss are answered again. */

const QUICK_VAD = { expectedMs: 6000, silenceMs: 2200, earlySilenceMs: 3500, noSpeechMs: 20000, maxMs: 45000 };

const quick = {
  active: false, left: false, group: null, options: [], optionIndex: 0, index: 0, items: [], redo: false,
  redoQueue: [], phase: "idle", rec: null, listens: 0, shown: false, gen: 0, resolve: null, focusMarksById: {},
};

/* One topic; resolves with the answers (each {q, reaction, missed, transcript, res, redo}). */
function runQuickGroup(group) {
  return new Promise((resolve) => {
    Object.assign(quick, {
      active: true, left: false, group, options: group.options || [group], optionIndex: 0, index: 0, items: [],
      redo: false, redoQueue: [], phase: "idle", rec: null, listens: 0, shown: false, gen: quick.gen + 1,
      resolve, focusMarksById: {},
    });
    switchView("answer");
    $("ans-slide").hidden = true;
    $("ans-hint").hidden = true;
    showQuickQuestion();
  });
}

function quickTotal() {
  return quick.redo ? quick.redoQueue.length : quick.group.questions.length;
}

function showQuickQuestion() {
  const q = quick.redo ? quick.redoQueue[quick.index] : quick.group.questions[quick.index];
  if (!q) { quickWaitAndShow(); return; }
  const gen = ++quick.gen;
  Object.assign(quick, { q, phase: "listen" });
  $("ans-where").textContent = `快问快答 · ${quick.group.title} · ${quick.redo ? "重答 " : ""}${quick.index + 1} / ${quickTotal()}`;
  $("ans-question").textContent = quick.shown ? q.text : "题目只放声音，答一两句就好";
  $("ans-question").classList.toggle("hidden-text", !quick.shown);
  $("ans-feedback").hidden = true;
  $("ans-meter").hidden = true;
  quickButtons();
  ansStatus("🔊 听题…", "listen");
  quick.listens++;
  speak(q.text, "sentence").then(() => {
    if (quick.active && quick.phase === "listen" && gen === quick.gen) quickStartRecording();
  });
}

/* Buttons while a question is played or answered. */
function quickButtons(main = "") {
  ansButtons({ main });
  const before = !quick.rec || !quick.rec.firstVoice;
  $("btn-ans-replay").hidden = quick.redo || !before;
  $("btn-ans-text").hidden = quick.redo || quick.shown;
  $("btn-ans-skip").hidden = quick.redo || quick.items.length > 0 || quick.options.length < 2 || !before;
  $("btn-ans-skip").innerHTML = "换一组 <kbd>S</kbd>";
}

async function quickStartRecording() {
  const gen = quick.gen;
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch (e) {
    toast("拿不到麦克风权限：" + e.message, 4000);
    quickFinish(null, { missed: true, reaction: 0, answerS: 0 });
    return;
  }
  if (gen !== quick.gen || !quick.active) { stream.getTracks().forEach((t) => t.stop()); return; }
  const rec = { stream, chunks: [], started: performance.now(), firstVoice: 0, lastVoice: 0, gen };
  quick.rec = rec;
  quick.phase = "rec";
  fx.recStart();
  rec.recorder = new MediaRecorder(stream);
  rec.recorder.ondataavailable = (e) => { if (e.data.size) rec.chunks.push(e.data); };
  rec.stopped = new Promise((resolve) => { rec.recorder.onstop = resolve; });
  rec.recorder.start();
  quickButtons("答完了 <kbd>⏎</kbd>");
  ansStatus("🎙 用英文答一两句，说完停一下就会进下一题", "rec");
  $("ans-meter").hidden = false;
  let ctx;
  try { ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch { return; }
  rec.ctx = ctx;
  const an = ctx.createAnalyser();
  an.fftSize = 1024;
  ctx.createMediaStreamSource(stream).connect(an);
  const vad = createVad(QUICK_VAD);
  const buf = new Float32Array(an.fftSize);
  let lastActive = 0;
  const tick = () => {
    if (quick.rec !== rec) return;
    an.getFloatTimeDomainData(buf);
    let sum = 0;
    for (let k = 0; k < buf.length; k++) sum += buf[k] * buf[k];
    const rms = Math.sqrt(sum / buf.length);
    const now = performance.now();
    const v = vad.step(rms, now);
    if (v.loud) {
      if (!rec.firstVoice) { rec.firstVoice = now; quickButtons("答完了 <kbd>⏎</kbd>"); }
      rec.lastVoice = now;
    }
    if (now - lastActive > 2000 && typeof markActive === "function") { markActive(); lastActive = now; }
    $("ans-level").style.width = `${Math.min(100, rms * 600)}%`;
    $("ans-clock").textContent = rec.firstVoice ? `${((rec.firstVoice - rec.started) / 1000).toFixed(1)} 秒开口` : "等你开口…";
    if (v.action === "nospeech") { quickStop(true); return; }
    if (v.action === "stop") { quickStop(false); return; }
    if (v.stopsIn !== null) ansStatus(`停顿中… ${(v.stopsIn / 1000).toFixed(1)} 秒后进下一题，接着说就不会停`, "rec");
    else if (v.spoke) ansStatus("🎙 在听，说完停一下就会进下一题", "rec");
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

function quickClose(rec) {
  if (rec.recorder && rec.recorder.state !== "inactive") rec.recorder.stop();
  rec.stream.getTracks().forEach((t) => t.stop());
  if (rec.ctx) rec.ctx.close().catch(() => {});
  if (quick.rec === rec) quick.rec = null;
  $("ans-meter").hidden = true;
}

/* The answer ended: hand it to the background and play the next question at once. */
async function quickStop(missed = false) {
  const rec = quick.rec;
  if (!rec) return;
  const ended = performance.now();
  quick.phase = "next";
  quickClose(rec);
  ansButtons({});
  await rec.stopped;
  if (rec.gen !== quick.gen || !quick.active) return;
  const said = !missed && rec.firstVoice;
  if (said && typeof addSpeech === "function") addSpeech(Math.min(45000, rec.lastVoice - rec.firstVoice));
  const blob = said ? new Blob(rec.chunks, { type: rec.recorder.mimeType || "audio/webm" }) : null;
  quickFinish(blob, {
    missed: !said,
    reaction: said ? (rec.firstVoice - rec.started) / 1000 : 0,
    answerS: (ended - rec.started) / 1000,
  });
}

function quickFinish(blob, { missed, reaction, answerS }) {
  const q = quick.q;
  const pending = quickSubmit(q, blob, { missed, reaction, answerS, listens: quick.listens, shown: quick.shown, redo: quick.redo });
  if (quick.redo) {
    const item = quick.items.find((a) => a.q.id === q.id);
    if (item) item.redoPending = pending;
  } else {
    quick.items.push({ q, reaction, missed, pending, res: null });
  }
  quick.index++;
  quick.listens = 0;
  quick.shown = quick.redo;
  if (quick.index < quickTotal()) ansStatus("下一题…", "listen");
  showQuickQuestion();
}

/* Save and judge one answer; the server transcribes it. Never rejects. */
async function quickSubmit(q, blob, o) {
  const form = new FormData();
  form.append("kind", "quick");
  form.append("ref", q.id);
  form.append("try_no", o.redo ? "2" : "1");
  form.append("hint", "0");
  form.append("listens", String(o.listens));
  form.append("text_shown", o.shown ? "1" : "0");
  form.append("reaction_s", o.reaction.toFixed(2));
  form.append("answer_s", o.answerS.toFixed(1));
  if (o.redo) form.append("marks", JSON.stringify(quick.focusMarksById[q.id] || []));
  if (o.missed) form.append("missed", "1");
  if (blob) {
    try {
      const stats = speechStats(await frameLoudness(blob));
      for (const [k, v] of Object.entries(stats)) if (v !== null && v !== undefined) form.append(k, String(v));
    } catch { /* the pauses are optional */ }
    form.append("audio", blob, "quick");
  }
  try {
    const r = await fetch("/api/answer-attempts", { method: "POST", body: form });
    const res = await r.json();
    if (!r.ok) return { judge: null, error: res.error || `HTTP ${r.status}` };
    return res;
  } catch (e) {
    return { judge: null, error: "没保存上：" + e.message };
  }
}

/* All four answered: one wait, then the feedback. */
async function quickWaitAndShow() {
  const gen = ++quick.gen;
  quick.phase = "judging";
  ansButtons({});
  $("ans-meter").hidden = true;
  $("ans-question").textContent = "";
  const list = quick.redo
    ? quick.items.filter((a) => a.redoPending).map((a) => a.redoPending)
    : quick.items.map((a) => a.pending);
  let done = 0;
  const show = () => ansStatus(`正在判断 ${list.length} 道题…（${done} / ${list.length} 好了）`, "busy");
  show();
  await Promise.all(list.map((p) => p.then(() => { done++; if (gen === quick.gen) show(); })));
  if (gen !== quick.gen || !quick.active) return;
  for (const a of quick.items) {
    a.res = a.res || await a.pending;
    a.transcript = a.res.transcript || "";
    if (a.redoPending) a.redo = await a.redoPending;
  }
  quickFeedback();
}

function quickFeedback() {
  quick.phase = "feedback";
  const marks = [];
  const lines = [];
  let overall = "";
  for (const [n, a] of quick.items.entries()) {
    const J = a.res.judge;
    if (J && J.overall && !overall) overall = J.overall;
    const off = a.missed || (J && !J.content_ok);
    const mark = a.missed ? "✗" : !J ? "·" : J.content_ok ? "✓" : "✗";
    const note = a.missed ? "没听到回答" : !J ? `没判断（${escapeHtml(a.res.error || "出了点问题")}），算练过`
      : off ? "可能没听懂" : "答到点了";
    const fixedMarks = a.res.marks && a.res.marks.length
      ? ` · 上次标的 ${a.res.marks.length} 处对了 ${(J && J.fixed || []).filter(Boolean).length} 处` : "";
    const RJ = a.redo && a.redo.judge;
    const hadMarks = (quick.focusMarksById[a.q.id] || []).length;
    const redo = !a.redo ? "" : !RJ ? " · 重答没判断"
      : hadMarks && (RJ.fixed || []).length ? ` · 重答改对 ${RJ.fixed.filter(Boolean).length} / ${RJ.fixed.length} 处`
      : RJ.content_ok ? " · 重答答到点了 ✓" : " · 重答还没答到点";
    const detail = [];
    if (off || a.missed) detail.push(`<p class="quick-q">${escapeHtml(a.q.text)} ${playButton(a.q.text)}</p>`);
    if (a.transcript) detail.push(fullAnswer(a.transcript, J && J.corrected));
    if (a.redo && a.redo.transcript) detail.push(`<p class="talk-note">重答：${escapeHtml(a.redo.transcript)}</p>`);
    lines.push(`<details class="quick-line ${off ? "off" : ""}"${off ? " open" : ""}>
      <summary><b>${mark}</b> 第 ${n + 1} 题 · ${a.missed ? "" : `${a.reaction.toFixed(1)} 秒开口 · `}${note}${fixedMarks}${redo}</summary>
      ${detail.join("") || `<p class="talk-note">没有内容</p>`}
    </details>`);
    if (J && a.res.marks) a.res.marks.forEach((m, k) => { if (!(J.fixed || [])[k]) marks.push({ ...m, qid: a.q.id }); });
    for (const m of (J && J.suggestions) || []) {
      if (!marks.some((x) => x.qid === a.q.id && x.better === m.better)) marks.push({ ...m, qid: a.q.id });
    }
  }
  const focus = quick.redo ? quick.focus : marks.slice(0, 2);
  const parts = [];
  if (overall) parts.push(`<p class="ans-overall"><b>整体：</b>${escapeHtml(overall)}</p>`);
  if (focus.length) {
    parts.push(`<div class="quick-marks"><b>${quick.redo ? "这两处" : "这一组要改的地方（重答时重点改）"}</b>${focus.map((m) =>
      `<div class="fb-row"><span class="fb-label">你说的</span><span class="fb-said">${diffHtml(m.said, m.better)}</span></div>
       <div class="fb-row"><span class="fb-label">改好的</span><span class="fb-better">${escapeHtml(m.better)}${playButton(m.better)}</span></div>`).join("")}</div>`);
  }
  parts.push(`<div class="quick-lines">${lines.join("")}</div>`);
  $("ans-feedback").innerHTML = parts.join("");
  $("ans-feedback").hidden = false;
  $("ans-question").textContent = "";
  if (!quick.redo) {
    quick.focus = focus;
    quick.focusMarksById = {};
    for (const m of focus) (quick.focusMarksById[m.qid] ||= []).push({ said: m.said, better: m.better });
    const ids = new Set(focus.map((m) => m.qid));
    const needs = quick.items.filter((a) => a.missed || (a.res.judge && (!a.res.judge.content_ok || ids.has(a.q.id))));
    if (needs.length) {
      quick.redoQueue = needs.map((a) => a.q);
      quick.phase = "redo-ready";
      ansButtons({ main: `重答这 ${needs.length} 题 <kbd>⏎</kbd>` });
      $("btn-ans-skip").hidden = false;
      $("btn-ans-skip").innerHTML = "不重答了 <kbd>S</kbd>";
      ansStatus("先点 🔊 听一下改好的说法。重答时可以看题目文字", "again");
      return;
    }
  }
  ansButtons({ main: "继续 <kbd>⏎</kbd>" });
  const judged = quick.items.filter((a) => a.res && a.res.judge).length;
  if (quick.redo) ansStatus("这一组练完了 ✓", "pass");
  else if (!judged) ansStatus("这一组没判断上，算练过", "");
  else ansStatus(judged < quick.items.length ? "判断了的都答到了 ✓" : "这一组都答到了 ✓", "pass");
}

function quickEnd(left = false) {
  quick.gen++;
  stopSpeech();
  if (quick.rec) quickClose(quick.rec);
  quick.active = false;
  quick.left = left;
  quick.phase = "idle";
  const resolve = quick.resolve;
  quick.resolve = null;
  if (resolve) resolve(quick.items);
}

function quickClick(id) {
  if (id === "btn-ans-main") {
    if (quick.phase === "rec") quickStop(false);
    else if (quick.phase === "redo-ready") {
      Object.assign(quick, { redo: true, index: 0, shown: true });
      $("ans-feedback").hidden = true;
      showQuickQuestion();
    } else if (quick.phase === "feedback") quickEnd(false);
  } else if (id === "btn-ans-replay") {
    if (quick.redo || !["listen", "rec"].includes(quick.phase) || (quick.rec && quick.rec.firstVoice)) return;
    if (quick.rec) quickClose(quick.rec);
    stopSpeech();
    showQuickQuestion();
  } else if (id === "btn-ans-text") {
    if (quick.redo || !quick.q || !["listen", "rec"].includes(quick.phase)) return;
    quick.shown = true;
    $("ans-question").textContent = quick.q.text;
    $("ans-question").classList.remove("hidden-text");
    $("btn-ans-text").hidden = true;
  } else if (id === "btn-ans-skip") {
    if (quick.phase === "redo-ready") { quickEnd(false); return; }
    if (quick.redo || quick.items.length || quick.options.length < 2 || (quick.rec && quick.rec.firstVoice)) return;
    if (quick.rec) quickClose(quick.rec);
    stopSpeech();
    quick.optionIndex = (quick.optionIndex + 1) % quick.options.length;
    Object.assign(quick, { group: quick.options[quick.optionIndex], index: 0, listens: 0, shown: false });
    showQuickQuestion();
  } else if (id === "btn-ans-leave") {
    quickEnd(true);
  }
}

if (typeof document !== "undefined") document.addEventListener("DOMContentLoaded", wireAnswer);
