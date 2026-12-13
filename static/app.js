"use strict";

/* ---------- state ---------- */

const state = {
  items: [],
  sections: [],
  engine: "browser",
  mastery: { score: 85, days: 2 },
  queue: [],          // items in the current scope, in practice order
  pos: 0,
  slow: false,
  recording: null,    // {recorder, stream, chunks, recognition, heard}
  myAudioUrl: null,
  voice: null,
  tts: null,          // "azure" | "openai" | null (browser voice)
  ttsVersion: null,
  audio: null,        // currently playing model reading
  playing: null,      // {text, kind} of the reading in progress (audio or browser voice)
  hoverSpeak: true,   // speak a word when the pointer rests on it
  hoverTimer: null,
  wordsPrefetched: null,
  ttsFailed: false,   // last natural-voice request failed (retried on the next play)
  ttsWarned: false,
  token: null,        // {token, region, at}
};

const $ = (id) => document.getElementById(id);

const store = {
  get(key, fallback) {
    try { const v = localStorage.getItem("dicta." + key); return v === null ? fallback : JSON.parse(v); }
    catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem("dicta." + key, JSON.stringify(value)); } catch { /* ignore */ }
  },
};

function toast(msg, ms = 2600) {
  const el = $("toast");
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => { el.hidden = true; }, ms);
}

async function api(path, opts = {}) {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    ...opts,
  });
  if (res.status === 401) { location.href = "/login"; throw new Error("login required"); }
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

/* ---------- words ---------- */

const STOP = new Set(["the", "a", "an", "to", "of", "and", "or", "in", "on", "for", "with",
  "we", "i", "i'd", "it", "is", "are", "be", "this", "that", "our", "my", "let", "me"]);

function tokens(text) {
  // words as they appear, keeping apostrophes and inner hyphens
  return text.match(/[A-Za-z0-9]+(?:['’\-][A-Za-z0-9]+)*/g) || [];
}

function norm(word) {
  return word.toLowerCase().replace(/’/g, "'");
}

// compare units: split hyphenated words so "trade-off" matches "trade off"
function units(text) {
  const out = [];
  for (const w of tokens(text)) for (const p of norm(w).split("-")) if (p) out.push(p);
  return out;
}

function stem(word) {
  return norm(word).slice(0, 5);
}

function keyStems(item) {
  const s = new Set();
  for (const w of tokens(item.expression)) {
    const n = norm(w);
    if (n.length > 2 && !STOP.has(n)) s.add(stem(n));
  }
  return s;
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

/* ---------- speech synthesis ---------- */

const PREFERRED_VOICES = ["Ava", "Samantha", "Google US English", "Aria", "Jenny", "Allison", "Zoe"];

function pickVoice() {
  const voices = speechSynthesis.getVoices().filter((v) => v.lang && v.lang.startsWith("en"));
  if (!voices.length) return null;
  const saved = store.get("voice", null);
  if (saved) { const v = voices.find((x) => x.name === saved); if (v) return v; }
  // macOS downloadable voices sound far better than the compact defaults
  for (const tier of ["Premium", "Enhanced"]) {
    const v = voices.find((x) => x.name.includes(tier) && x.lang === "en-US");
    if (v) return v;
  }
  for (const name of PREFERRED_VOICES) {
    const v = voices.find((x) => x.name.includes(name) && x.lang === "en-US");
    if (v) return v;
  }
  return voices.find((v) => v.lang === "en-US") || voices[0];
}

function ttsUrl(text) {
  // v changes with the voice settings, so old clips cached under the same text are never reused
  return "/api/tts?text=" + encodeURIComponent(text) + "&v=" + (state.ttsVersion || "0");
}

function stopSpeech() {
  if ("speechSynthesis" in window) speechSynthesis.cancel();
  if (state.audio) { state.audio.pause(); state.audio = null; }
  state.playing = null;
  updatePlayButton();
}

function isPaused() {
  if (!state.playing) return false;
  if (state.audio) return state.audio.paused && !state.audio.ended;
  return "speechSynthesis" in window && speechSynthesis.paused;
}

function updatePlayButton() {
  const b = $("btn-play");
  if (!b) return;
  const sentence = state.playing && state.playing.kind === "sentence";
  if (sentence && !isPaused()) b.textContent = "❚❚ 暂停";
  else if (sentence && isPaused()) b.textContent = "▶ 继续";
  else b.textContent = "▶ 听";
}

/* Space / play button: play, pause, resume the current sentence */
function togglePlay() {
  const item = current();
  if (!item) return;
  const p = state.playing;
  if (p && p.kind === "sentence" && p.text === item.example) {
    if (state.audio) {
      if (state.audio.paused) state.audio.play().catch(() => {}); else state.audio.pause();
    } else if ("speechSynthesis" in window) {
      if (speechSynthesis.paused) speechSynthesis.resume(); else speechSynthesis.pause();
    }
    updatePlayButton();
    return;
  }
  speak(item.example);
}

function finished(token) {
  if (state.playing === token) { state.playing = null; state.audio = null; updatePlayButton(); }
}

function speakBrowser(text, rate) {
  if (!("speechSynthesis" in window)) { toast("这个浏览器不支持朗读"); return; }
  const u = new SpeechSynthesisUtterance(text);
  if (!state.voice) state.voice = pickVoice();
  if (state.voice) u.voice = state.voice;
  u.lang = "en-US";
  u.rate = rate;
  const token = state.playing;
  u.onend = () => finished(token);
  u.onerror = () => finished(token);
  speechSynthesis.speak(u);
  updatePlayButton();
}

/* kind: "sentence", "phrase" (the expression) or "word" */
function speak(text, kind = "sentence") {
  stopSpeech();
  const token = { text, kind };
  state.playing = token;
  if (state.tts) {
    const a = new Audio(ttsUrl(text));
    a.addEventListener("ended", () => finished(token));
    a.addEventListener("play", updatePlayButton);
    a.addEventListener("pause", updatePlayButton);
    a.preservesPitch = true;
    // single words stay at natural speed: stretching a short clip makes it sound buzzy
    a.playbackRate = state.slow && kind !== "word" ? 0.8 : 1.0;
    a.addEventListener("playing", () => { state.ttsFailed = false; }, { once: true });
    state.audio = a;
    const fallback = () => {
      if (state.audio !== a) return;
      state.audio = null;
      state.playing = token;
      state.ttsFailed = true;
      if (!state.ttsWarned) {
        state.ttsWarned = true;
        toast("这一次自然语音没生成出来，临时用了浏览器的声音。下次播放会自动重试。", 4500);
      }
      speakBrowser(text, browserRate(kind));
    };
    a.addEventListener("error", fallback, { once: true });
    a.play().catch((e) => { if (e.name !== "AbortError") fallback(); });
    updatePlayButton();
    return;
  }
  speakBrowser(text, browserRate(kind));
}

function browserRate(kind) {
  if (kind === "word") return state.slow ? 0.6 : 0.8;
  return state.slow ? 0.72 : 0.95;
}

/* Warm the audio cache one request at a time, so a play the user asks for
   never waits behind a burst of background requests. A newer call cancels the older queue. */
let prefetchGen = 0;
const prefetched = new Set();

async function warm(texts) {
  const gen = ++prefetchGen;
  for (const t of texts) {
    if (gen !== prefetchGen || state.ttsFailed) return;
    if (prefetched.has(t)) continue;
    try {
      const r = await fetch(ttsUrl(t));
      if (r.ok) { await r.blob(); prefetched.add(t); }
    } catch { /* ignore */ }
  }
}

/* the current and next sentences */
function prefetch() {
  if (!state.tts || state.ttsFailed) return;
  const texts = [];
  for (const d of [0, 1]) {
    const item = state.queue[(state.pos + d) % state.queue.length];
    if (item) texts.push(item.example);
  }
  warm(texts);
}

function renderVoiceSelect() {
  const wrap = $("voice-wrap");
  if (state.tts || !("speechSynthesis" in window)) { wrap.hidden = true; return; }
  const voices = speechSynthesis.getVoices().filter((v) => v.lang && v.lang.startsWith("en"));
  if (!voices.length) { wrap.hidden = true; return; }
  wrap.hidden = false;
  const sel = $("voice");
  const current = (state.voice || pickVoice() || {}).name;
  sel.innerHTML = voices.map((v) =>
    `<option value="${escapeHtml(v.name)}">${escapeHtml(v.name)} (${v.lang})</option>`).join("");
  if (current) sel.value = current;
}

/* ---------- scope & queue ---------- */

function scopeOptions() {
  const count = (f) => state.items.filter(f).length;
  const opts = [
    ["top25", `精选 25 条（${count((i) => i.top25)}）`],
    ["high", `高优先级（${count((i) => i.priority === "high")}）`],
    ["todo", `还没说顺（${count((i) => !["mastered", "review"].includes(i.status))}）`],
    ["review", `待复习（${count((i) => i.status === "review")}）`],
    ["all", `全部（${state.items.length}）`],
  ];
  for (const s of state.sections) {
    opts.push([`s${s.number}`, `${s.number}. ${s.title}（${count((i) => i.section === s.number)}）`]);
  }
  const word = store.get("scope", "top25");
  if (word.startsWith("w:")) opts.push([word, `包含 “${word.slice(2)}”`]);
  return opts;
}

function scopeFilter(scope) {
  if (scope === "top25") return (i) => i.top25;
  if (scope === "high") return (i) => i.priority === "high";
  if (scope === "todo") return (i) => !["mastered", "review"].includes(i.status);
  if (scope === "review") return (i) => i.status === "review";
  if (scope.startsWith("s")) { const n = Number(scope.slice(1)); return (i) => i.section === n; }
  if (scope.startsWith("w:")) {
    const w = scope.slice(2);
    return (i) => units(i.example).includes(w);
  }
  return () => true;
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function buildQueue(keepCurrent) {
  const scope = store.get("scope", "top25");
  const order = store.get("order", "seq");
  const currentId = keepCurrent && state.queue[state.pos] ? state.queue[state.pos].id : null;
  let q = state.items.filter(scopeFilter(scope));
  if (!q.length && scope === "top25") q = state.items.slice();
  if (order === "shuffle") q = shuffle(q.slice());
  state.queue = q;
  const idx = currentId ? q.findIndex((i) => i.id === currentId) : -1;
  state.pos = idx >= 0 ? idx : Math.min(store.get("pos." + scope, 0), Math.max(q.length - 1, 0));
}

function renderScopeSelect() {
  const sel = $("scope");
  const current = store.get("scope", "top25");
  sel.innerHTML = "";
  for (const [value, label] of scopeOptions()) {
    const o = document.createElement("option");
    o.value = value;
    o.textContent = label;
    sel.appendChild(o);
  }
  sel.value = current;
  $("order").value = store.get("order", "seq");
}

/* ---------- practice card ---------- */

const STATUS_LABEL = { new: "新", learning: "练习中", mastered: "已说顺", review: "待复习" };
const CATEGORY_LABEL = { "搭配": "搭配", "术语": "术语", "话语块": "话语块" };

function current() {
  return state.queue[state.pos];
}

function renderCard() {
  const item = current();
  hideResult();
  resetMine();
  if (!item) {
    $("expression-text").textContent = "这个范围里没有句子";
    for (const id of ["section-label", "category", "status", "stress", "meaning", "note", "sentence", "history"])
      $(id).textContent = "";
    $("counter").textContent = "0 / 0";
    return;
  }
  $("counter").textContent = `${state.pos + 1} / ${state.queue.length}`;
  $("section-label").textContent = `${item.section}. ${item.section_title.split(" — ")[0]}`;
  $("category").textContent = CATEGORY_LABEL[item.category] || item.category;
  const st = $("status");
  st.textContent = STATUS_LABEL[item.status];
  st.dataset.status = item.status;
  renderWords($("expression-text"), item.expression, null, null);
  $("stress").textContent = item.stress ? `重音：${item.stress}` : "";
  $("meaning").textContent = item.meaning;
  $("note").innerHTML = item.note ? escapeHtml(item.note).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>") : "";
  renderSentence(item, null);
  $("history").textContent = item.attempts
    ? `练过 ${item.attempts} 次 · 最好 ${item.best} · 上次 ${item.last}`
    : "还没练过";
  store.set("pos." + store.get("scope", "top25"), state.pos);
  prefetch();
}

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/* Render `text` as individually speakable words.
   keys: stems to highlight; problems: Set of word indices to mark as mispronounced */
function renderWords(el, text, keys, problems) {
  el.innerHTML = "";
  const parts = text.split(/([A-Za-z0-9]+(?:['’\-][A-Za-z0-9]+)*)/);
  let wi = 0;
  for (let k = 0; k < parts.length; k++) {
    const part = parts[k];
    if (k % 2 === 0) { el.appendChild(document.createTextNode(part)); continue; }
    const span = document.createElement("span");
    span.className = "w";
    span.textContent = part;
    if (keys && keys.has(stem(part))) span.classList.add("key");
    if (problems && problems.has(wi)) span.classList.add("bad");
    span.title = "点击或停留单独听";
    span.addEventListener("click", () => { cancelHover(); speak(part, "word"); });
    span.addEventListener("mouseenter", () => scheduleHover(part, span));
    span.addEventListener("mouseleave", cancelHover);
    el.appendChild(span);
    wi++;
  }
}

function renderSentence(item, problems) {
  renderWords($("sentence"), item.example, keyStems(item), problems);
}

/* ---------- hover to hear a word ---------- */

const HOVER_DELAY_MS = 450;   // resting time before a word is spoken; passing over does nothing

function hoverAllowed() {
  if (!state.hoverSpeak || state.recording) return false;
  // never cut into the full sentence, playing or paused
  if (state.playing && state.playing.kind === "sentence") return false;
  return true;
}

function scheduleHover(word, span) {
  cancelHover();
  if (!hoverAllowed()) return;
  span.classList.add("pending");
  state.hoverTimer = setTimeout(() => {
    span.classList.remove("pending");
    state.hoverTimer = null;
    if (hoverAllowed()) speak(word, "word");
  }, HOVER_DELAY_MS);
  state.hoverSpan = span;
}

function cancelHover() {
  if (state.hoverTimer) clearTimeout(state.hoverTimer);
  state.hoverTimer = null;
  if (state.hoverSpan) state.hoverSpan.classList.remove("pending");
  state.hoverSpan = null;
}

/* make each word's audio ready the first time the pointer enters the sentence */
function prefetchWords() {
  const item = current();
  if (!item || !state.hoverSpeak || !state.tts || state.ttsFailed) return;
  if (state.wordsPrefetched === item.id) return;
  state.wordsPrefetched = item.id;
  const words = [...new Set([...tokens(item.expression), ...tokens(item.example)])];
  warm([item.example, item.expression, ...words]);
}

function go(delta) {
  if (state.recording) return;
  if (!state.queue.length) return;
  state.pos = (state.pos + delta + state.queue.length) % state.queue.length;
  stopSpeech();
  renderCard();
}

/* ---------- recording ---------- */

function setRecordButton(on) {
  const b = $("btn-record");
  b.classList.toggle("on", on);
  b.textContent = on ? "■ 停止" : "● 录音";
}

async function startRecording() {
  if (state.recording || !current()) return;
  cancelHover();
  stopSpeech();
  hideResult();
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch (e) {
    toast("拿不到麦克风权限：" + e.message, 4000);
    return;
  }
  const rec = { stream, chunks: [], heard: [], recognition: null, item: current() };
  rec.recorder = new MediaRecorder(stream);
  rec.recorder.ondataavailable = (e) => { if (e.data.size) rec.chunks.push(e.data); };
  rec.stopped = new Promise((resolve) => { rec.recorder.onstop = resolve; });
  rec.recorder.start();

  if (state.engine === "browser") {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (SR) {
      const r = new SR();
      r.lang = "en-US";
      r.continuous = true;
      r.interimResults = false;
      r.onresult = (e) => {
        for (let i = e.resultIndex; i < e.results.length; i++)
          if (e.results[i].isFinal) rec.heard.push(e.results[i][0].transcript);
      };
      rec.recogDone = new Promise((resolve) => { r.onend = resolve; r.onerror = resolve; });
      try { r.start(); rec.recognition = r; } catch { rec.recognition = null; }
    }
  }
  state.recording = rec;
  setRecordButton(true);
}

async function stopRecording() {
  const rec = state.recording;
  if (!rec) return;
  state.recording = null;
  setRecordButton(false);
  rec.recorder.stop();
  if (rec.recognition) rec.recognition.stop();
  await rec.stopped;
  rec.stream.getTracks().forEach((t) => t.stop());
  const blob = new Blob(rec.chunks, { type: rec.recorder.mimeType || "audio/webm" });
  setMine(blob);

  showPending();
  try {
    const result = state.engine === "azure"
      ? await assessAzure(blob, rec.item)
      : await assessBrowser(rec);
    if (!result) return;
    showResult(rec.item, result);
    if (!result.noSpeech) await saveAttempt(rec.item, result);
  } catch (e) {
    console.error(e);
    showError("评分失败：" + (e.message || e));
  }
}

function toggleRecording() {
  if (state.recording) stopRecording(); else startRecording();
}

function setMine(blob) {
  resetMine();
  state.myAudioUrl = URL.createObjectURL(blob);
  $("btn-mine").disabled = false;
}

function resetMine() {
  if (state.myAudioUrl) URL.revokeObjectURL(state.myAudioUrl);
  state.myAudioUrl = null;
  $("btn-mine").disabled = true;
}

function playMine() {
  if (!state.myAudioUrl) return;
  stopSpeech();
  new Audio(state.myAudioUrl).play();
}

/* ---------- scoring: browser (rough) ---------- */

async function assessBrowser(rec) {
  if (!rec.recognition) {
    showError("这个浏览器不支持语音识别，没法打分。请用 Chrome 或 Safari，或者配置 Azure。");
    return null;
  }
  await Promise.race([rec.recogDone, new Promise((r) => setTimeout(r, 4000))]);
  const target = units(rec.item.example);
  const heard = units(rec.heard.join(" "));
  if (!heard.length) {
    return { engine: "browser", score: 0, problems: new Set(), problemWords: [], noSpeech: true, message: "没听到声音，再试一次。这次不记成绩。" };
  }
  const matched = lcsMatch(target, heard);
  const score = Math.round((matched.size / target.length) * 100);
  const problemUnits = new Set(target.map((_, i) => i).filter((i) => !matched.has(i)));
  return {
    engine: "browser",
    score,
    ...mapUnitProblems(rec.item.example, problemUnits),
    message: "简易评分：只判断每个词有没有被听懂，不评重音和语调。",
  };
}

/* map problem indices over units(example) back to indices over tokens(example) */
function mapUnitProblems(example, problemUnits) {
  const problems = new Set();
  const words = new Set();
  let u = 0;
  tokens(example).forEach((tok, wi) => {
    for (const p of norm(tok).split("-")) {
      if (!p) continue;
      if (problemUnits.has(u)) { problems.add(wi); words.add(norm(tok)); }
      u++;
    }
  });
  return { problems, problemWords: [...words] };
}

/* ---------- scoring: Azure pronunciation assessment ---------- */

const AZURE_SDK_URL = "https://cdn.jsdelivr.net/npm/microsoft-cognitiveservices-speech-sdk@1/distrib/browser/microsoft.cognitiveservices.speech.sdk.bundle-min.js";

function loadAzureSdk() {
  if (window.SpeechSDK || document.getElementById("azure-sdk")) return;
  const s = document.createElement("script");
  s.id = "azure-sdk";
  s.src = AZURE_SDK_URL;
  s.onerror = () => toast("Azure Speech SDK 加载失败，检查网络", 5000);
  document.head.appendChild(s);
}

async function getToken() {
  if (state.token && Date.now() - state.token.at < 8 * 60 * 1000) return state.token;
  const t = await api("/api/speech-token");
  state.token = { ...t, at: Date.now() };
  return state.token;
}

async function toPcm16k(blob) {
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const decoded = await ctx.decodeAudioData(await blob.arrayBuffer());
  ctx.close();
  const rate = 16000;
  const off = new OfflineAudioContext(1, Math.ceil(decoded.duration * rate), rate);
  const src = off.createBufferSource();
  src.buffer = decoded;
  src.connect(off.destination);
  src.start();
  const rendered = await off.startRendering();
  const f32 = rendered.getChannelData(0);
  const i16 = new Int16Array(f32.length);
  for (let i = 0; i < f32.length; i++) {
    const s = Math.max(-1, Math.min(1, f32[i]));
    i16[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return i16;
}

async function assessAzure(blob, item) {
  const SDK = window.SpeechSDK;
  if (!SDK) throw new Error("Azure Speech SDK 没加载上，检查网络");
  const { token, region } = await getToken();
  const pcm = await toPcm16k(blob);

  const format = SDK.AudioStreamFormat.getWaveFormatPCM(16000, 16, 1);
  const push = SDK.AudioInputStream.createPushStream(format);
  push.write(pcm.buffer);
  push.close();

  const speechConfig = SDK.SpeechConfig.fromAuthorizationToken(token, region);
  speechConfig.speechRecognitionLanguage = "en-US";
  speechConfig.setProperty(SDK.PropertyId.Speech_SegmentationSilenceTimeoutMs, "2000");
  const recognizer = new SDK.SpeechRecognizer(speechConfig, SDK.AudioConfig.fromStreamInput(push));
  const pa = new SDK.PronunciationAssessmentConfig(
    item.example,
    SDK.PronunciationAssessmentGradingSystem.HundredMark,
    SDK.PronunciationAssessmentGranularity.Phoneme,
    true,
  );
  pa.enableProsodyAssessment = true;
  pa.applyTo(recognizer);

  const result = await new Promise((resolve, reject) => {
    recognizer.recognizeOnceAsync(
      (r) => { recognizer.close(); resolve(r); },
      (err) => { recognizer.close(); reject(new Error(err)); },
    );
  });

  if (result.reason !== SDK.ResultReason.RecognizedSpeech) {
    return { engine: "azure", score: 0, problems: new Set(), problemWords: [], noSpeech: true, message: "没识别到语音，再试一次。这次不记成绩。" };
  }
  const pr = SDK.PronunciationAssessmentResult.fromResult(result);
  const words = (pr.detailResult && pr.detailResult.Words) || [];

  // Align Azure's word list to the sentence; Insertion words are extra speech, skip them.
  const target = units(item.example);
  const assessed = words.filter((w) => (w.PronunciationAssessment || {}).ErrorType !== "Insertion");
  const azUnits = assessed.map((w) => norm(w.Word).replace(/[^a-z0-9']/g, ""));
  const problemUnits = new Set();
  const pairs = lcsMatch(target, azUnits);
  for (let ti = 0; ti < target.length; ti++) {
    if (!pairs.has(ti)) { problemUnits.add(ti); continue; }
    const pa2 = assessed[pairs.get(ti)].PronunciationAssessment || {};
    const bad = (pa2.ErrorType && pa2.ErrorType !== "None") || (pa2.AccuracyScore ?? 100) < 60;
    if (bad) problemUnits.add(ti);
  }

  const r2 = (x) => (typeof x === "number" && !Number.isNaN(x) ? Math.round(x) : null);
  return {
    engine: "azure",
    score: r2(pr.pronunciationScore) ?? 0,
    accuracy: r2(pr.accuracyScore),
    fluency: r2(pr.fluencyScore),
    completeness: r2(pr.completenessScore),
    prosody: r2(pr.prosodyScore),
    ...mapUnitProblems(item.example, problemUnits),
    message: "红色的词读得不准或漏读了，点它可以单独听。",
  };
}

/* ---------- results ---------- */

function band(score) {
  if (score >= 85) return "good";
  if (score >= 70) return "ok";
  return "low";
}

function hideResult() {
  $("result").hidden = true;
}

function showPending() {
  $("result").hidden = false;
  $("score-big").textContent = "…";
  $("score-big").dataset.band = "";
  $("subscores").innerHTML = "";
  $("result-msg").textContent = "正在打分";
}

function showError(msg) {
  $("result").hidden = false;
  $("score-big").textContent = "—";
  $("score-big").dataset.band = "";
  $("subscores").innerHTML = "";
  $("result-msg").textContent = msg;
}

function showResult(item, r) {
  $("result").hidden = false;
  const big = $("score-big");
  big.textContent = r.score;
  big.dataset.band = band(r.score);
  const subs = [["准确度", r.accuracy], ["流利度", r.fluency], ["完整度", r.completeness], ["韵律", r.prosody]]
    .filter(([, v]) => v !== null && v !== undefined);
  $("subscores").innerHTML = subs.map(([label, v]) =>
    `<div class="sub"><span>${label}</span><div class="bar"><i style="width:${v}%" data-band="${band(v)}"></i></div><b>${v}</b></div>`,
  ).join("");
  $("result-msg").textContent = r.message || "";
  if (item === current()) renderSentence(item, r.problems);
}

async function saveAttempt(item, r) {
  await api("/api/attempts", {
    method: "POST",
    body: JSON.stringify({
      item_id: item.id,
      engine: r.engine,
      score: r.score,
      accuracy: r.accuracy ?? null,
      fluency: r.fluency ?? null,
      completeness: r.completeness ?? null,
      prosody: r.prosody ?? null,
      problem_words: r.problemWords,
    }),
  });
  // refresh this item's numbers without rebuilding the queue
  const data = await api("/api/items");
  const fresh = new Map(data.items.map((i) => [i.id, i]));
  for (const list of [state.items, state.queue]) {
    for (let i = 0; i < list.length; i++) {
      const f = fresh.get(list[i].id);
      if (f) list[i] = f;
    }
  }
  const cur = current();
  if (cur && cur.id === item.id) {
    $("history").textContent = `练过 ${cur.attempts} 次 · 最好 ${cur.best} · 上次 ${cur.last}`;
    $("status").textContent = STATUS_LABEL[cur.status];
    $("status").dataset.status = cur.status;
  }
}

/* ---------- progress view ---------- */

async function renderProgress() {
  const p = await api("/api/progress");
  const t = p.totals;
  $("stats").innerHTML = [
    ["已说顺", `${t.mastered} / ${t.total}`],
    ["练过", `${t.practised}`],
    ["今天录音", `${p.today} 次`],
    ["待复习", `${t.review}`],
  ].map(([k, v]) => `<div class="stat"><span>${k}</span><b>${v}</b></div>`).join("");

  $("section-bars").innerHTML = p.sections.map((s) => {
    const pctM = s.total ? (s.mastered / s.total) * 100 : 0;
    const pctP = s.total ? (s.practised / s.total) * 100 : 0;
    return `<button class="secrow" data-scope="s${s.number}">
      <span class="sectitle">${s.number}. ${escapeHtml(s.title.split(" — ")[0])}</span>
      <div class="bar wide"><i class="practised" style="width:${pctP}%"></i><i class="mastered" style="width:${pctM}%"></i></div>
      <span class="secnum">${s.mastered} / ${s.total}</span>
    </button>`;
  }).join("");

  const words = $("problem-words");
  words.innerHTML = p.problem_words.length
    ? p.problem_words.map((w) => `<button class="word" data-word="${escapeHtml(w.word)}">${escapeHtml(w.word)} <small>${w.count}</small></button>`).join("")
    : `<p class="hint">还没有数据，先去练几句。</p>`;
}

function practiseScope(scope) {
  store.set("scope", scope);
  store.set("pos." + scope, 0);
  renderScopeSelect();
  buildQueue(false);
  switchView("practice");
  renderCard();
}

/* ---------- views & wiring ---------- */

function switchView(name) {
  for (const t of document.querySelectorAll(".tab")) t.classList.toggle("active", t.dataset.view === name);
  $("view-practice").hidden = name !== "practice";
  $("view-progress").hidden = name !== "progress";
  if (name === "progress") renderProgress().catch((e) => toast(e.message));
}

function wire() {
  for (const t of document.querySelectorAll(".tab")) t.addEventListener("click", () => switchView(t.dataset.view));
  $("scope").addEventListener("change", (e) => practiseScope(e.target.value));
  $("order").addEventListener("change", (e) => { store.set("order", e.target.value); buildQueue(true); renderCard(); });
  $("btn-play").addEventListener("click", togglePlay);
  $("btn-stop").addEventListener("click", stopSpeech);
  $("sentence").addEventListener("mouseenter", prefetchWords);
  $("hover-speak").checked = state.hoverSpeak;
  $("hover-speak").addEventListener("change", (e) => {
    state.hoverSpeak = e.target.checked;
    store.set("hoverSpeak", state.hoverSpeak);
    cancelHover();
  });
  $("btn-slow").addEventListener("click", () => {
    state.slow = !state.slow;
    $("btn-slow").classList.toggle("on", state.slow);
  });
  $("btn-record").addEventListener("click", toggleRecording);
  $("btn-mine").addEventListener("click", playMine);
  $("btn-prev").addEventListener("click", () => go(-1));
  $("btn-next").addEventListener("click", () => go(1));
  $("btn-expression").addEventListener("click", () => { cancelHover(); if (current()) speak(current().expression, "phrase"); });
  $("expression").addEventListener("mouseenter", prefetchWords);
  $("voice").addEventListener("change", (e) => {
    store.set("voice", e.target.value);
    state.voice = pickVoice();
    if (current()) speak(current().example);
  });
  $("section-bars").addEventListener("click", (e) => {
    const b = e.target.closest(".secrow"); if (b) practiseScope(b.dataset.scope);
  });
  $("problem-words").addEventListener("click", (e) => {
    const b = e.target.closest(".word"); if (b) practiseScope("w:" + b.dataset.word);
  });

  document.addEventListener("keydown", (e) => {
    if (e.target.closest("select, input, textarea") || e.metaKey || e.ctrlKey || e.altKey) return;
    if ($("view-practice").hidden) return;
    const k = e.key.toLowerCase();
    if (k === " ") { e.preventDefault(); togglePlay(); }
    else if (k === "escape") stopSpeech();
    else if (k === "e") $("btn-expression").click();
    else if (k === "r") toggleRecording();
    else if (k === "p") playMine();
    else if (k === "s") $("btn-slow").click();
    else if (k === "arrowright") go(1);
    else if (k === "arrowleft") go(-1);
  });

  if ("speechSynthesis" in window) {
    speechSynthesis.onvoiceschanged = () => { state.voice = pickVoice(); renderVoiceSelect(); };
  }
}

async function init() {
  state.hoverSpeak = store.get("hoverSpeak", true);
  wire();
  try {
    const data = await api("/api/items");
    state.items = data.items;
    state.sections = data.sections;
    state.engine = data.engine;
    state.mastery = data.mastery;
    state.tts = data.tts;
    state.ttsVersion = data.tts_version;
  } catch (e) {
    toast("题库加载失败：" + e.message, 5000);
    return;
  }
  const eng = $("engine");
  if (state.engine === "azure") {
    loadAzureSdk();
    eng.textContent = "Azure 评分";
    eng.title = "发音评分来自 Azure 发音评估";
  } else {
    eng.textContent = "简易评分";
    eng.title = "没有配置 Azure：用浏览器语音识别粗略判断每个词有没有被听懂";
  }
  const voiceNames = { azure: "Azure 自然语音", openai: "OpenAI 自然语音" };
  eng.textContent += state.tts ? ` · ${voiceNames[state.tts]}` : " · 浏览器语音";
  renderVoiceSelect();
  renderScopeSelect();
  buildQueue(false);
  renderCard();
}

document.addEventListener("DOMContentLoaded", init);
