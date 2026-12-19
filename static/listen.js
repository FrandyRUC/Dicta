"use strict";

/* ---------- Listen & Repeat (docs/LISTEN-AND-REPEAT.md) ----------
   One sentence at a time, with as few key presses as possible:
   the sentence plays (audio only) → recording starts by itself when it ends → the
   learner says it back → a pause ends the recording (or Enter) → it is sent at once →
   the sentence, its Chinese, the transcript and the comparison are shown → Enter for
   the next sentence (it plays by itself), R to say it again.

   Before the first word, Space plays the sentence again: the waiting recording is
   dropped, not counted, and starts again when the sentence ends. The plays are counted,
   never penalised. Esc while recording drops that recording and starts a fresh one.

   The text is never on the page before the first submission: the session gives ids and
   the audio comes from /api/listening/audio/<id>. Only when no natural voice is set up
   does the server send the text, for the browser's voice.

   A failure of the system (microphone, upload, recogniser) never counts as a listening
   error: nothing is saved, and the recording stays on the page to send again.

   Uses app.js (api, $, toast, speak, stopSpeech, escapeHtml, fx, state, switchView,
   toPcm16k, reportClient, sleep), vad.js (createVad, expectedSpeakingMs), recall.js
   (pcmToWav), answer.js (micProblem) and activity.js (markActive, addSpeech), all
   loaded before this file. */

const LR = {
  minRecordS: 0.6,
  paMaxS: 29.5,          // Azure assesses pronunciation on at most 30 s
  // when a pause ends the recording (vad.js): before about 70 % of the time the sentence
  // takes, a pause is usually recalling the rest, so it waits longer
  vad: { silenceMs: 1500, earlySilenceMs: 3000, noSpeechMs: 15000, maxMs: 45000 },
};

const lr = {
  overview: null, level: null, topic: "",
  session: null, list: [], i: 0, cur: null, browserVoice: false,
  phase: "home", gen: 0,
  plays: 0, firstPlayAt: null, lastPlayAt: null, audio: null, modelMs: 0,
  rec: null, take: null,          // take: {blob, url, seconds, ...} — a recording waiting to be (re)sent
  attempts: [],                   // replies for the current sentence (first, then retries)
  main: null, alt: null,
};

/* ---------- start page ---------- */

async function openListen() {
  if (lr.phase !== "home" && lr.phase !== "summary") return;   // a session in progress stays as it is
  showListenPanel("home");
  try {
    lr.overview = await api("/api/listening");
  } catch (e) {
    $("lr-levels").innerHTML = `<p class="hint">加载失败：${escapeHtml(e.message)}</p>`;
    return;
  }
  renderListenHome();
}

function showListenPanel(which) {
  $("lr-home").hidden = which !== "home";
  $("lr-run").hidden = which !== "run";
  $("lr-summary").hidden = which !== "summary";
  if (which === "home") lr.phase = "home";
}

function renderListenHome() {
  const o = lr.overview;
  const notes = [];
  if (!o.ready.stt) notes.push("服务器没有配置语音识别（STT_PROVIDER / AZURE_SPEECH_KEY），录音没法评估。先在 .env 里配好再练。");
  else if (!o.ready.pronunciation) notes.push("没有配置 Azure Speech：只比对听写的词，不给发音反馈。");
  if (o.ready.voice === "browser") notes.push("没有配置自然语音（Azure / OpenAI），用浏览器的声音读，会比较生硬。");
  $("lr-setup").textContent = notes.join(" ");
  $("lr-setup").hidden = !notes.length;
  const avail = o.levels.filter((l) => l.sentences);
  if (lr.level === null || !avail.some((l) => l.level === lr.level)) lr.level = avail.length ? avail[0].level : null;
  $("lr-levels").innerHTML = o.levels.map((l) => {
    const acc = l.first_accuracy !== null ? ` · 第一次复述准确率 ${l.first_accuracy}%` : "";
    return `<button class="lr-level${l.level === lr.level ? " on" : ""}" role="radio" aria-checked="${l.level === lr.level}"
      data-level="${l.level}" ${l.sentences ? "" : "disabled"}>
      <b>Level ${l.level}</b><span>${escapeHtml(l.name)} · ${l.seconds[0] ? `${l.seconds[0]}–${l.seconds[1]} 秒` : `${l.seconds[1]} 秒以内`}</span>
      <small>${l.sentences ? `${l.sentences} 句，练过 ${l.practised} 句${acc}` : "没有这个长度的句子"}</small></button>`;
  }).join("");
  const sel = $("lr-topic");
  sel.innerHTML = `<option value="">All topics</option>` + o.topics.map((t) =>
    `<option value="${escapeHtml(t.topic)}">${escapeHtml(t.topic)} (${t.sentences})</option>`).join("");
  sel.value = o.topics.some((t) => t.topic === lr.topic) ? lr.topic : "";
  $("btn-lr-start").disabled = !avail.length || !o.ready.stt;
  const recent = o.recent || [];
  $("lr-recent-block").hidden = !recent.length;
  $("lr-recent").innerHTML = recent.map((r) => {
    const acc = r.first_accuracy !== null ? `第一次复述准确率 ${r.first_accuracy}%` : "没有能判断的复述";
    const rep = r.replays_avg !== null ? ` · 平均重听 ${r.replays_avg} 次` : "";
    return `<li><span>${escapeHtml(r.day)} · ${r.level ? "Level " + r.level : "所有难度"}${r.topic ? " · " + escapeHtml(r.topic) : ""}</span>
      <b>${r.sentences} 句 · ${acc}${rep}</b></li>`;
  }).join("");
}

async function startListenSession() {
  if (lr.starting) return;
  lr.starting = true;
  $("btn-lr-start").disabled = true;
  try {
    const s = await api("/api/listening/sessions", {
      method: "POST", body: JSON.stringify({ level: lr.level, topic: lr.topic || null }),
    });
    Object.assign(lr, { session: s.session, list: s.sentences, i: 0, browserVoice: s.browser_voice });
  } catch (e) {
    toast("开始不了：" + e.message, 4000);
    return;
  } finally {
    lr.starting = false;
    $("btn-lr-start").disabled = false;
  }
  showListenPanel("run");
  showListenSentence();
}

/* ---------- one sentence ---------- */

function lrStatus(text, cls = "") {
  const el = $("lr-status");
  el.textContent = text;
  el.className = "auto-state talk-status" + (cls ? " " + cls : "");
}

function lrButtons(main = null, alt = null) {
  const m = $("btn-lr-main"), a = $("btn-lr-alt");
  m.hidden = !main;
  m.disabled = false;
  m.innerHTML = main ? main.label : "";
  lr.main = main ? main.action : null;
  a.hidden = !alt;
  a.innerHTML = alt ? alt.label : "";
  lr.alt = alt ? alt.action : null;
}

function lrStep(step) {
  const order = ["listen", "repeat", "feedback"];
  const at = order.indexOf(step);
  for (const li of $("lr-steps").children) {
    const mine = order.indexOf(li.dataset.step);
    li.classList.toggle("current", mine === at);
    li.classList.toggle("done", mine < at);
    if (mine === at) li.setAttribute("aria-current", "step"); else li.removeAttribute("aria-current");
  }
}

function showListenSentence() {
  lr.gen++;
  lr.cur = lr.list[lr.i];
  dropTake();
  Object.assign(lr, { attempts: [], plays: 0, firstPlayAt: null, lastPlayAt: null, phase: "listen", modelMs: 0 });
  const c = lr.cur;
  $("lr-where").textContent = `Listen & Repeat · 第 ${lr.i + 1} 句，共 ${lr.list.length} 句 · Level ${c.level} · ${c.topic}`;
  $("lr-feedback").hidden = true;
  $("lr-feedback").innerHTML = "";
  $("lr-mine").hidden = true;
  $("lr-meter").hidden = true;
  playListenSentence();
}

function renderPlays() {
  const n = lr.plays;
  const after = lr.attempts.length ? "（看过原句后）" : "";
  $("lr-plays").textContent = n ? `已播放 ${n} 次${after}` : "";
  $("lr-play-label").textContent = lr.attempts.length ? "再听原句" : (n ? "再听一遍" : "播放这一句");
}

function stopListenAudio() {
  if (lr.audio) { lr.audio.pause(); lr.audio = null; }
  $("btn-lr-play").classList.remove("playing");
}

/* Play the model reading; one play is counted when the sound actually starts.
   Before the first submission, recording starts by itself when the reading ends. */
async function playListenSentence() {
  if (lr.phase === "sending") return;
  if (lr.rec) {
    if (lr.rec.voiced) return;               // already speaking: a replay would be recorded
    dropRecording();                         // waiting for the first word: drop it, play again
  }
  stopListenAudio();
  stopSpeech();
  const gen = lr.gen;
  const before = lr.phase === "feedback";    // after the reveal: just listen, no recording
  if (!before) {
    lr.phase = "listen";
    lrStep("listen");
    lrButtons();
    lrStatus("🔊 听…", "listen");
  }
  const pill = $("btn-lr-play");
  const counted = () => {
    if (gen !== lr.gen) return;
    const now = Date.now() / 1000;
    lr.plays++;
    if (!lr.firstPlayAt) lr.firstPlayAt = now;
    lr.lastPlayAt = now;
    renderPlays();
    if (typeof markActive === "function") markActive();
  };
  const done = (ok) => {
    if (gen !== lr.gen) return;
    pill.classList.remove("playing");
    if (lr.phase !== "listen") return;
    if (ok) startListenRecording();
    else {
      lrButtons({ label: "● 开始说 <kbd>R</kbd>", action: startListenRecording });
      if (!lr.plays) $("btn-lr-main").disabled = true;
    }
  };
  pill.classList.add("playing");
  if (lr.browserVoice) {
    counted();
    const t0 = performance.now();
    const r = await speak(lr.cur.text, "sentence");
    if (r === "ended") lr.modelMs = performance.now() - t0;
    done(r === "ended");
    return;
  }
  const a = new Audio(`/api/listening/audio/${encodeURIComponent(lr.cur.id)}`);
  lr.audio = a;
  let started = false;
  a.addEventListener("loadedmetadata", () => { if (isFinite(a.duration)) lr.modelMs = a.duration * 1000; });
  a.addEventListener("playing", () => { if (!started) { started = true; counted(); } });
  a.addEventListener("ended", () => { if (lr.audio === a) lr.audio = null; done(true); });
  a.addEventListener("error", () => {
    if (lr.audio !== a) return;
    lr.audio = null;
    lrStatus("这一句的音频没放出来（朗读服务出错或网络问题）。按空格再试。", "idle");
    if (typeof reportClient === "function") reportClient("listen_audio", lr.cur.id, "audio element error");
    done(false);
  }, { once: true });
  try { await a.play(); } catch (e) {
    if (e.name === "AbortError") return;
    lrStatus(e.name === "NotAllowedError" ? "浏览器不让自动播放：按空格或点「播放这一句」。" : "播放失败，按空格再试。", "idle");
    done(false);
  }
}

/* ---------- recording ---------- */

/* Start recording; it waits for the first word, and a pause after speaking ends it. */
async function startListenRecording() {
  if (lr.rec || !lr.cur || lr.phase === "sending") return;
  if (!lr.plays && !lr.attempts.length) { lrStatus("先听一遍再复述。按空格播放。", "idle"); return; }
  stopListenAudio();
  stopSpeech();
  const gen = lr.gen;
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch (e) {
    if (gen !== lr.gen) return;
    lr.phase = "listen";
    lrButtons({ label: "● 开始说 <kbd>R</kbd>", action: startListenRecording });
    lrStatus(micProblem(e).replace("再按回车", "再按 R"), "idle");
    return;
  }
  if (gen !== lr.gen || state.view !== "listen" || lr.rec) { stream.getTracks().forEach((t) => t.stop()); return; }
  const rec = { stream, chunks: [], gen, started: 0, voiced: false, firstVoice: 0, lastVoice: 0 };
  try {
    rec.recorder = new MediaRecorder(stream);
  } catch (e) {
    stream.getTracks().forEach((t) => t.stop());
    lrStatus(micProblem({ name: "NotSupportedError", message: e.message }), "idle");
    return;
  }
  dropTake();
  lr.rec = rec;
  lr.phase = "recording";
  rec.recorder.ondataavailable = (e) => { if (e.data.size) rec.chunks.push(e.data); };
  rec.stopped = new Promise((resolve) => { rec.recorder.onstop = resolve; });
  lrStep("repeat");
  $("lr-mine").hidden = true;
  $("lr-meter").hidden = false;
  $("lr-clock").textContent = "等你开口…";
  lrButtons({ label: "说完了 <kbd>⏎</kbd>", action: stopListenRecording },
    { label: "作废重录 <kbd>Esc</kbd>", action: restartListenRecording });
  const again = lr.attempts.length ? "再说一遍原句" : "把听到的句子原样说出来";
  lrStatus(`🎙 ${again}，说完停一下就会自动结束。还没开口时按空格可以再听`, "rec");
  fx.recStart();
  await sleep(160);                         // the start beep is not recorded
  if (lr.rec !== rec) return;
  rec.recorder.start();
  rec.started = performance.now();
  rec.toRecordS = lr.firstPlayAt ? Date.now() / 1000 - lr.firstPlayAt : null;
  watchListenLevel(rec);
}

function watchListenLevel(rec) {
  let ctx;
  try { ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch { return; }
  rec.ctx = ctx;
  const an = ctx.createAnalyser();
  an.fftSize = 1024;
  ctx.createMediaStreamSource(rec.stream).connect(an);
  const buf = new Float32Array(an.fftSize);
  // how long the sentence takes to say: from the length of the reading when known
  const modelMs = lr.modelMs || (lr.cur.seconds || 4) * 1000;   // the estimate before the audio's length is known
  const expectedMs = expectedSpeakingMs("", modelMs);
  const vad = createVad({ ...LR.vad, expectedMs: Math.max(1500, expectedMs) });
  const tick = () => {
    if (lr.rec !== rec) return;
    an.getFloatTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    const rms = Math.sqrt(sum / buf.length);
    const now = performance.now();
    const r = vad.step(rms, now);
    if (r.loud) {
      if (!rec.firstVoice) rec.firstVoice = now;
      rec.lastVoice = now;
    }
    if (r.spoke && !rec.voiced) {
      rec.voiced = true;
      lrStatus("🎙 在听…说完停一下，或者按回车", "rec");
    }
    $("lr-level").style.width = `${Math.min(100, rms * 600)}%`;
    if (rec.voiced) {
      const s = (now - rec.started) / 1000;
      $("lr-clock").textContent = `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
    }
    if (r.action === "stop") { stopListenRecording(); return; }
    if (r.action === "nospeech") { listenNoSpeech(); return; }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

/* Close the microphone; the recording's chunks stay on `rec`. */
function closeListenRec(rec) {
  try { if (rec.recorder.state !== "inactive") rec.recorder.stop(); } catch { /* already stopped */ }
  rec.stream.getTracks().forEach((t) => t.stop());
  if (rec.ctx) rec.ctx.close().catch(() => {});
  if (lr.rec === rec) lr.rec = null;
  $("lr-meter").hidden = true;
}

/* Drop the recording in progress without sending it. */
function dropRecording() {
  if (lr.rec) closeListenRec(lr.rec);
}

/* Esc while recording: this one does not count, start a fresh one. */
function restartListenRecording() {
  if (!lr.rec) return;
  dropRecording();
  lrStatus("这一段作废了，重新说。", "rec");
  startListenRecording();
}

/* Nothing said for a while: stop waiting, without sending anything. */
function listenNoSpeech() {
  dropRecording();
  lr.phase = "listen";
  lrStep("listen");
  lrButtons({ label: "● 开始说 <kbd>R</kbd>", action: startListenRecording });
  lrStatus("没听到你说话。按空格再听一遍，或者按 R 开始说。", "idle");
}

/* The recording ended (a pause, Enter, or the button): send it straight away. */
async function stopListenRecording() {
  const rec = lr.rec;
  if (!rec) return;
  if (!rec.started) { dropRecording(); return; }    // still in the start beep: nothing recorded yet
  const seconds = (performance.now() - rec.started) / 1000;
  closeListenRec(rec);
  await rec.stopped;
  if (rec.gen !== lr.gen) return;
  if (rec.voiced && typeof addSpeech === "function") addSpeech(Math.min(60000, rec.lastVoice - rec.firstVoice));
  const blob = new Blob(rec.chunks, { type: rec.recorder.mimeType || "audio/webm" });
  if (!blob.size || seconds < LR.minRecordS || !rec.voiced) {
    lr.phase = "listen";
    lrStep("listen");
    lrButtons({ label: "● 开始说 <kbd>R</kbd>", action: startListenRecording });
    lrStatus(!rec.voiced ? "没录到说话的声音：看看麦克风是不是静音了，按 R 再说。这次不算。" : "录得太短了，按 R 再说。这次不算。", "idle");
    return;
  }
  lr.take = { blob, url: URL.createObjectURL(blob), seconds, toRecordS: rec.toRecordS, plays: lr.plays,
    firstPlayAt: lr.firstPlayAt, lastPlayAt: lr.lastPlayAt };
  submitListenTake();
}

/* After a failed send, the recording that is still on the page. */
function renderTake() {
  const t = lr.take;
  $("lr-mine").innerHTML = t
    ? `<button class="btn small" id="btn-lr-mine">▶ 听这段录音 <kbd>P</kbd></button><span class="hint">${t.seconds.toFixed(1)} 秒</span>`
    : "";
  $("lr-mine").hidden = !t;
}

function dropTake() {
  if (lr.take && lr.take.url && !lr.take.kept) URL.revokeObjectURL(lr.take.url);
  lr.take = null;
}

/* The recording waiting to be re-sent, else the latest one with feedback. */
function playListenMine(url) {
  const last = lr.attempts[lr.attempts.length - 1];
  const u = url || (lr.take && lr.take.url) || (last && last.mineUrl);
  if (!u) return;
  stopListenAudio();
  stopSpeech();
  const a = new Audio(u);
  state.audio = a;
  a.play().catch(() => toast("录音没放出来", 2000));
}

/* The recording as a 16 kHz WAV (for Azure's pronunciation assessment); the original
   when it cannot be converted or is too long to be assessed. */
async function listenUploadBlob(t) {
  if (t.seconds <= LR.paMaxS && typeof toPcm16k === "function" && typeof pcmToWav === "function") {
    try {
      const pcm = await toPcm16k(t.blob);
      if (pcm.length) return { blob: new Blob([pcmToWav([pcm], 16000)], { type: "audio/wav" }), name: "repeat.wav" };
    } catch (e) {
      console.warn("could not convert the recording to WAV; sending it as recorded:", e);
    }
  }
  const ext = (t.blob.type.includes("mp4") ? "m4a" : t.blob.type.includes("ogg") ? "ogg" : "webm");
  return { blob: t.blob, name: "repeat." + ext };
}

/* ---------- send and reveal ---------- */

async function submitListenTake() {
  const t = lr.take;
  if (!t || lr.phase === "sending") return;
  const gen = lr.gen;
  lr.phase = "sending";
  lrButtons();
  $("lr-mine").hidden = true;
  lrStep("feedback");
  lrStatus("正在识别和对照…", "busy");
  const sent = performance.now();
  let res;
  try {
    const up = await listenUploadBlob(t);
    const form = new FormData();
    form.append("session", lr.session);
    form.append("item_id", lr.cur.id);
    form.append("plays", String(t.plays));
    if (t.firstPlayAt) form.append("first_play_at", t.firstPlayAt.toFixed(3));
    if (t.lastPlayAt) form.append("last_play_at", t.lastPlayAt.toFixed(3));
    if (t.toRecordS !== null && t.toRecordS >= 0) form.append("to_record_s", t.toRecordS.toFixed(1));
    form.append("record_s", t.seconds.toFixed(1));
    form.append("audio", up.blob, up.name);
    const r = await fetch("/api/listening/attempts", { method: "POST", body: form });
    if (r.status === 401) { location.href = "/login"; return; }
    const body = await r.json().catch(() => ({}));
    if (!r.ok) {
      const e = new Error(body.error || `HTTP ${r.status}`);
      Object.assign(e, { status: r.status, body });
      throw e;
    }
    res = body;
  } catch (e) {
    if (gen !== lr.gen) return;
    listenSubmitFailed(e);
    return;
  }
  if (gen !== lr.gen) return;
  t.kept = true;                                   // its URL stays for replay beside the feedback
  res.mineUrl = t.url;
  lr.take = null;
  lr.attempts.push(res);
  if (typeof reportClient === "function") {
    reportClient("listen_timing", lr.cur.id, `第 ${res.attempt.attempt_no} 次复述：停止后 ${((performance.now() - sent) / 1000).toFixed(2)} 秒出结果（服务器 ${res.ms} ms）`);
  }
  renderListenFeedback();
}

/* Nothing was saved. The recording stays here unless sending it again cannot help. */
function listenSubmitFailed(e) {
  lr.phase = "failed";
  lrStep("repeat");
  if (typeof reportClient === "function") reportClient("listen_upload", lr.cur.id, e.message);
  const again = { label: "重新说 <kbd>R</kbd>", action: startListenRecording };
  const refused = (e.status === 422 && e.body && e.body.no_speech) || (e.status >= 400 && e.status < 500 && e.status !== 503);
  if (refused) {
    dropTake();
    renderTake();
    lr.phase = "listen";
    lrButtons(again);
    lrStatus(e.status === 422
      ? "没有识别出文字，这次不算。说大声、清楚一点，按 R 再说。"
      : `服务器收不了这段录音（${e.message}）。这不算你听错了，按 R 再说。`, "idle");
    return;
  }
  renderTake();
  lrButtons({ label: "重新提交 <kbd>⏎</kbd>", action: submitListenTake }, again);
  lrStatus(e.status === 503 ? e.message : `没评估成（${e.message}）。录音还在，没有丢，可以重新提交。这次不算。`, "idle");
}

const LR_STATUS = {
  correct: "说对了", substitution: "说成了别的词", omission: "没说出来", uncertain: "不确定（识别不可靠，不算错）",
};
const LR_REASON = {
  term: "技术词识别器常写不对",
  pronunciation_disagrees: "发音评估听到了这个词，和识别结果不一致",
  listening_or_pronunciation: "分不清是没听出来还是发音让识别器听错",
  sounds_like: "听到的词和原词发音很接近",
};

/* The sentence word by word, each marked; extra words said shown where they came. */
function lrComparisonHtml(res) {
  const r = res.result;
  const ins = new Map();
  for (const x of r.insertions) ins.set(x.after, (ins.get(x.after) || []).concat(x.text));
  const parts = [];
  const extra = (k) => (ins.get(k) || []).map((t) =>
    `<span class="lr-w insertion" title="多说了的词">+${escapeHtml(t)}</span>`).join(" ");
  if (ins.has(-1)) parts.push(extra(-1));
  for (const w of r.words) {
    let title = LR_STATUS[w.status];
    if (w.heard) title += `：识别到「${w.heard}」`;
    if (w.reason) title += `（${LR_REASON[w.reason] || w.reason}）`;
    if (w.pron !== undefined) title += ` · 发音 ${w.pron}`;
    const heard = w.status === "substitution" && w.heard ? `<small>${escapeHtml(w.heard)}</small>` : "";
    parts.push(`<span class="lr-w ${w.status}" title="${escapeHtml(title)}">${escapeHtml(w.text)}${heard}</span>`);
    if (ins.has(w.i)) parts.push(extra(w.i));
  }
  return `<p class="lr-compare">${parts.join(" ")}</p>`;
}

function lrNumbersHtml(res) {
  const m = res.result.metrics;
  const acc = m.word_accuracy !== null ? `${m.word_accuracy}%` : "—";
  const items = [
    `<span><b>${acc}</b>复述准确率</span>`,
    `<span><b>${m.correct}/${m.reference_words - m.uncertain}</b>说对的词</span>`,
  ];
  if (m.omissions) items.push(`<span><b>${m.omissions}</b>没说出来</span>`);
  if (m.substitutions) items.push(`<span><b>${m.substitutions}</b>说成别的</span>`);
  if (m.insertions) items.push(`<span><b>${m.insertions}</b>多说的</span>`);
  if (m.uncertain) items.push(`<span><b>${m.uncertain}</b>不确定（不算）</span>`);
  return `<div class="lr-numbers">${items.join("")}</div>`;
}

function lrPronHtml(res) {
  const p = res.result.pronunciation;
  if (!res.pronunciation_ready) return `<p class="hint">发音：没有配置 Azure Speech，这里只看听写的词。</p>`;
  if (!p) return `<p class="hint">发音：${escapeHtml(res.pronunciation_error || "这次没有发音评估结果")}，复述的对照不受影响。</p>`;
  const bits = [];
  if (p.pron !== null) bits.push(`综合 ${p.pron}`);
  if (p.accuracy !== null) bits.push(`准确度 ${p.accuracy}`);
  if (p.fluency !== null) bits.push(`流利度 ${p.fluency}`);
  if (p.prosody !== null) bits.push(`语调节奏 ${p.prosody}`);
  return `<p class="lr-pron"><span class="kicker">发音（Azure，和复述准确率分开看）</span> ${bits.join(" · ")}</p>`;
}

function lrFocusHtml(res) {
  const f = res.result.focus;
  if (!f.length) {
    const m = res.result.metrics;
    return m.uncertain
      ? `<p class="fb-text">能判断的词都复述对了 ✓ 标成「不确定」的词识别不可靠，不算错。</p>`
      : `<p class="fb-text">整句都复述对了 ✓</p>`;
  }
  return `<ol class="lr-focus">${f.map((x) => {
    const word = x.kind !== "chunk" && x.kind !== "weak_forms"
      ? ` <button class="say" data-lr-say="${escapeHtml(x.text)}" title="单独听这个词" aria-label="单独听 ${escapeHtml(x.text)}">🔊</button>` : "";
    return `<li><span class="lr-focus-kind">${x.kind === "pronunciation" ? "发音" : "听"}</span>${escapeHtml(x.note)}${word}</li>`;
  }).join("")}</ol>`;
}

function renderListenFeedback() {
  const res = lr.attempts[lr.attempts.length - 1];
  const first = lr.attempts[0];
  const retry = res.attempt.attempt_no > 1;
  lr.phase = "feedback";
  lrStep("feedback");
  const parts = [];
  parts.push(`<p class="fb-kicker">${retry ? `第 ${res.attempt.attempt_no} 次（看过原句后的重试，单独记）` : "第一次提交（已保存，不会被后面的重试覆盖）"}</p>`);
  if (retry && first && first.result.metrics.word_accuracy !== null && res.result.metrics.word_accuracy !== null) {
    const a = first.result.metrics.word_accuracy, b = res.result.metrics.word_accuracy;
    parts.push(`<p class="lr-delta">第一次 ${a}% → 这次 ${b}%${b > a ? " ↑" : ""}</p>`);
  }
  parts.push(`<div class="lr-reveal"><span class="kicker">原句</span>
    <p class="lr-ref">${escapeHtml(res.reference)} <button class="say" id="btn-lr-ref-say" title="再听原句" aria-label="再听原句">🔊</button></p>
    <p class="lr-zh" id="lr-zh">${res.zh ? escapeHtml(res.zh) : (res.translation ? "中文加载中…" : "")}</p></div>`);
  parts.push(`<div class="lr-legend"><span class="lr-w correct">对</span><span class="lr-w substitution">说成别的</span>
    <span class="lr-w omission">没说</span><span class="lr-w insertion">+多说</span><span class="lr-w uncertain">不确定</span></div>`);
  parts.push(lrComparisonHtml(res));
  parts.push(`<p class="lr-heard"><span class="kicker">识别到你说的</span> ${escapeHtml(res.transcript)}</p>`);
  parts.push(lrNumbersHtml(res));
  parts.push(lrFocusHtml(res));
  parts.push(lrPronHtml(res));
  const mine = lr.attempts.map((a, k) => `<button class="btn small" data-lr-mine="${k}">▶ ${k === 0 ? "第一次的录音" : `第 ${k + 1} 次的录音`}</button>`);
  parts.push(`<div class="fb-media">${mine.join("")}</div>`);
  $("lr-feedback").innerHTML = parts.join("");
  $("lr-feedback").hidden = false;
  $("lr-mine").hidden = true;
  lr.plays = 0;                      // plays from here on belong to the retry
  lr.firstPlayAt = lr.lastPlayAt = null;
  renderPlays();
  $("lr-play-label").textContent = "再听原句";
  $("btn-lr-main").disabled = false;
  const last = lr.i + 1 >= lr.list.length;
  lrButtons({ label: last ? "结束这一组 <kbd>⏎</kbd>" : "下一句 <kbd>⏎</kbd>", action: nextListenSentence },
    { label: "再说一遍 <kbd>R</kbd>", action: startListenRecording });
  lrStatus(retry ? "可以再练，或者去下一句。" : "看一下对照：想练就再说一遍（R），这一次会单独记。", "idle");
  if (!res.zh && res.translation) loadListenZh(res);
}

async function loadListenZh(res) {
  const id = lr.cur.id, gen = lr.gen;
  try {
    const d = await api(`/api/translation/${encodeURIComponent(id)}`);
    res.zh = d.zh;
  } catch { res.zh = null; }
  if (gen !== lr.gen || !$("lr-zh")) return;
  $("lr-zh").textContent = res.zh || "中文没加载出来";
}

function nextListenSentence() {
  dropTake();
  for (const a of lr.attempts) if (a.mineUrl) URL.revokeObjectURL(a.mineUrl);
  if (lr.i + 1 >= lr.list.length) { finishListenSession(); return; }
  lr.i++;
  showListenSentence();
}

/* ---------- summary ---------- */

async function finishListenSession() {
  lr.gen++;
  dropRecording();
  stopListenAudio();
  dropTake();
  const sid = lr.session;
  showListenPanel("summary");
  lr.phase = "summary";
  $("lr-sum-sub").textContent = "正在汇总…";
  $("lr-sum-stats").innerHTML = "";
  $("lr-sum-focus").innerHTML = "";
  $("lr-sum-list").innerHTML = "";
  let d;
  try { d = await api(`/api/listening/sessions/${encodeURIComponent(sid)}/summary`); } catch (e) {
    $("lr-sum-sub").textContent = "汇总没加载出来：" + e.message;
    return;
  }
  const s = d.summary;
  if (!s.sentences) {
    $("lr-sum-sub").textContent = "这一组还没有提交过复述，没有记录。";
    return;
  }
  $("lr-sum-sub").textContent = `复述了 ${s.sentences} 句（这一组共 ${d.offered} 句）。准确率只算每句第一次提交。`;
  const stat = (label, value, note = "") => `<div class="stat"><span>${label}</span><b>${value}</b>${note ? `<small>${note}</small>` : ""}</div>`;
  $("lr-sum-stats").innerHTML = [
    stat("第一次复述准确率", s.first_accuracy !== null ? s.first_accuracy + "%" : "—", `${s.judged} 句能判断`),
    stat("平均重听", s.replays_avg !== null ? s.replays_avg + " 次" : "—", "第一次提交前，不扣分"),
    stat("重试提升", s.retry_gain !== null ? (s.retry_gain >= 0 ? "+" : "") + s.retry_gain : "—", s.retried ? `${s.retried} 句重试过` : "没有重试"),
    stat("发音（Azure）", s.pron_avg !== null ? s.pron_avg : "—", "和复述准确率分开"),
  ].join("");
  const extra = [];
  if (s.missed_words.length) extra.push(`<p class="hint">没复述出来或说成别的词：${s.missed_words.map(escapeHtml).join("、")}</p>`);
  if (s.pron_words.length) extra.push(`<p class="hint">发音值得练的词：${s.pron_words.map(escapeHtml).join("、")}</p>`);
  $("lr-sum-focus").innerHTML = `<h2>下次的重点</h2><p class="fb-text">${escapeHtml(s.recommendation)}</p>${extra.join("")}`;
  $("lr-sum-list").innerHTML = d.sentences.map((x) => {
    const first = x.attempts[0], last = x.attempts[x.attempts.length - 1];
    const acc = (a) => (a.word_accuracy !== null ? `${Math.round(a.word_accuracy)}%` : "—");
    const more = x.attempts.length > 1 ? ` → 重试 ${acc(last)}` : "";
    return `<li><p>${escapeHtml(x.text)}</p><small>第一次 ${acc(first)}（重听 ${first.replays ?? 0} 次）${more}</small></li>`;
  }).join("");
}

function leaveListenSession() {
  if (!lr.session) { showListenPanel("home"); return; }
  finishListenSession();
}

/* Leaving the page: a recording in progress is dropped; what was submitted is saved. */

/* Leaving the page: a recording in progress is dropped; what was sent is saved. */
function cancelListen() {
  lr.gen++;
  dropRecording();
  stopListenAudio();
  dropTake();
  if (lr.phase !== "home" && lr.phase !== "summary") {
    lr.phase = "home";                        // coming back starts from the choice of level
    lr.session = null;
  }
}

/* ---------- wiring ---------- */

function wireListen() {
  $("lr-levels").addEventListener("click", (e) => {
    const b = e.target.closest(".lr-level");
    if (!b || b.disabled) return;
    lr.level = Number(b.dataset.level);
    renderListenHome();
  });
  $("lr-topic").addEventListener("change", (e) => { lr.topic = e.target.value; });
  $("btn-lr-start").addEventListener("click", startListenSession);
  $("btn-lr-play").addEventListener("click", playListenSentence);
  $("btn-lr-main").addEventListener("click", () => { if (lr.main) lr.main(); });
  $("btn-lr-alt").addEventListener("click", () => { if (lr.alt) lr.alt(); });
  $("btn-lr-leave").addEventListener("click", leaveListenSession);
  $("lr-mine").addEventListener("click", (e) => { if (e.target.closest("#btn-lr-mine")) playListenMine(); });
  $("lr-feedback").addEventListener("click", (e) => {
    const say = e.target.closest("[data-lr-say]");
    if (say) { stopListenAudio(); speak(say.dataset.lrSay.toLowerCase(), "word"); return; }
    if (e.target.closest("#btn-lr-ref-say")) { playListenSentence(); return; }
    const m = e.target.closest("[data-lr-mine]");
    if (m) { const a = lr.attempts[Number(m.dataset.lrMine)]; if (a) playListenMine(a.mineUrl); }
  });
  $("btn-lr-again").addEventListener("click", startListenSession);
  $("btn-lr-home").addEventListener("click", () => { lr.session = null; openListen(); });

  document.addEventListener("keydown", (e) => {
    if (state.view !== "listen") return;
    if (e.target.closest("select, input, textarea") || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
    const k = e.key.toLowerCase();
    if (lr.phase === "home") {
      if (k === "enter" && !$("btn-lr-start").disabled) { e.preventDefault(); startListenSession(); }
      return;
    }
    if (lr.phase === "summary") {
      if (k === "enter") { e.preventDefault(); startListenSession(); }
      return;
    }
    if (e.target.closest("button") && (k === " " || k === "enter")) e.preventDefault();
    if (k === " ") { e.preventDefault(); playListenSentence(); }
    else if (k === "r") {
      e.preventDefault();
      if (lr.rec) restartListenRecording();
      else if (lr.phase !== "sending") startListenRecording();
    } else if (k === "p") playListenMine();
    else if (k === "enter") {
      e.preventDefault();
      if (lr.rec) { if (lr.rec.voiced) stopListenRecording(); }
      else if (lr.main && !$("btn-lr-main").disabled && !$("btn-lr-main").hidden) lr.main();
    } else if (k === "escape") {
      e.preventDefault();
      if (lr.rec) restartListenRecording();
      else leaveListenSession();
    }
  });
}

document.addEventListener("DOMContentLoaded", wireListen);
