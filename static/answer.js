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
