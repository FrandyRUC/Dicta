"use strict";

/* ---------- state ---------- */

const state = {
  items: [],
  byId: new Map(),
  sections: [],
  engine: "browser",
  passScore: 80,
  stages: {},
  today: null,        // last /api/today answer
  next: null,         // last /api/next answer: what "继续" holds (docs/UNITS.md)
  recall: null,       // the recall card being answered: {item, q, hint, tryNo, revealed, ...}
  session: null,      // {mode, queue:[{id, kind}], pos, ...} see startSession()
  slow: false,
  recording: null,    // {recorder, stream, chunks, recognition, heard, item, gen}
  myAudioUrl: null,
  voice: null,
  tts: null,          // "azure" | "openai" | null (browser voice)
  ttsVersion: null,
  audio: null,        // currently playing model reading
  playing: null,      // {text, kind, resolve} of the reading in progress
  hoverSpeak: true,
  soundFx: true,
  hoverTimer: null,
  wordsPrefetched: null,
  ttsFailed: false,
  lastSpeech: null,   // {text, via: "server" | "browser" | "none", why} of the last model reading
  token: null,        // Azure {token, region, at}
  auto: true,         // hands-free loop: listen → record → score → next
  autoGen: 0,         // bumped to cancel a pending automatic step
  autoTimer: null,
  idleReason: null,   // why the automatic loop is waiting for the user
  visitTries: 0,      // recordings scored on this visit to the card
  zhOpen: false,
  modelMs: new Map(), // sentence → how long the model reading took (ms)
  translation: false, // server can translate example sentences
  zh: new Map(),      // item id → Chinese of the example sentence
  zhLoading: new Map(),
  view: "home",
  holdToTalk: false,  // R or the record button is being held: letting go ends the recording
};

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function recPrompt() {
  return "🎙 请说，中间想一想没关系，说完会自动结束（也可以按 R）";
}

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
  const res = await fetch(path, { headers: { "Content-Type": "application/json" }, ...opts });
  if (res.status === 401) { location.href = "/login"; throw new Error("login required"); }
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || res.statusText);
  return data;
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

/* ---------- words ---------- */

const STOP = new Set(["the", "a", "an", "to", "of", "and", "or", "in", "on", "for", "with",
  "we", "i", "i'd", "it", "is", "are", "be", "this", "that", "our", "my", "let", "me"]);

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

/* ---------- stages ---------- */

const STAGE_NAMES = ["新句", "会读", "说顺", "脱口而出", "面试可用"];

function stars(stage) {
  return stage === 0 ? "☆" : "★".repeat(stage);
}

function stageLabel(stage) {
  return `${stars(stage)} ${STAGE_NAMES[stage]}`;
}

function shortDate(iso) {
  const [, m, d] = iso.split("-").map(Number);
  return `${m}月${d}日`;
}

/* What this sentence needs next, in one line. */
function nextStep(item) {
  const p = state.passScore;
  if (item.stage === 0) {
    return item.attempts
      ? `读到 ${p} 分就升到 ★ 会读。最好成绩 ${item.best}，差一点了。`
      : `第一次见到这句。读到 ${p} 分就升到 ★ 会读。`;
  }
  if (item.stage === 1) {
    return item.passed_today
      ? `今天已达标 ✓ 明天再读一次达标，就升到 ★★ 说顺（要隔天，才能确认不是短期记忆）。`
      : `今天读到 ${p} 分，就升到 ★★ 说顺。`;
  }
  if (item.passed_today) return `已说顺 ✓ 下次复习：${shortDate(item.next_due)}。`;
  if (item.due) return `该复习了。读到 ${p} 分，下次复习的间隔会拉长。`;
  return `已说顺 ✓ 下次复习：${shortDate(item.next_due)}。`;
}

/* ---------- speech synthesis ---------- */

const PREFERRED_VOICES = ["Ava", "Samantha", "Google US English", "Aria", "Jenny", "Allison", "Zoe"];

function pickVoice() {
  const voices = speechSynthesis.getVoices().filter((v) => v.lang && v.lang.startsWith("en"));
  if (!voices.length) return null;
  const saved = store.get("voice", null);
  if (saved) { const v = voices.find((x) => x.name === saved); if (v) return v; }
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

/* Recordings can be transcribed on the server (OpenAI or Azure). */
function serverStt() {
  return !!state.stt && state.stt !== "browser";
}

function ttsUrl(text) {
  return "/api/tts?text=" + encodeURIComponent(text) + "&v=" + (state.ttsVersion || "0");
}

function stopSpeech() {
  if ("speechSynthesis" in window) speechSynthesis.cancel();
  if (state.audio) { state.audio.pause(); state.audio = null; }
  if (state.playing && state.playing.resolve) state.playing.resolve("stopped");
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
  if (!item || state.recording) return;
  cancelAuto();
  if (item.isWord) { speak(item.word, "word"); return; }
  if (recallHidden()) {     // the answer stays hidden: replay the interviewer instead
    if (item.interviewer && state.recall.k === 0) speak(item.interviewer, "sentence");
    return;
  }
  if (recallActive()) { speak(state.recall.text, "sentence"); return; }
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

/* How a model reading ends. speak() resolves with one of:
   "ended"   it was played to the end, and the clip was checked to have sound in it;
   "stopped" something else stopped it (the user, the next card, a recording);
   "failed"  nothing could be played. Never treat this as heard: the automatic
             loop stops and says so instead of going on to record. */
function finished(token, how = "ended") {
  if (token.kind === "sentence" && token.startedAt && !token.wasPaused && !state.slow) {
    state.modelMs.set(token.text, performance.now() - token.startedAt);
  }
  if (state.playing === token) { state.playing = null; state.audio = null; updatePlayButton(); }
  if (token.resolve) token.resolve(how);
}

function failSpeech(token, why) {
  if (state.playing !== token) return;          // stopped in the meantime: not a failure
  token.failure = why;
  state.lastSpeech = { text: token.text, via: "none", why };
  console.warn(`no model reading for "${token.text}": ${why}`);
  reportClient("speech_failed", token.text, why);
  toast(`标准音没播出来：${why}`, 4000);
  finished(token, "failed");
}

/* The browser's own voice. Chrome drops an utterance spoken straight after
   cancel(), stays silent while a cancelled reading was paused, and now and then
   never starts at all; so: resume, wait a moment, watch that it starts, and try
   once more before giving up. */
function speakBrowser(text, rate, token, attempt = 0) {
  if (!("speechSynthesis" in window)) { failSpeech(token, "这个浏览器不支持朗读"); return; }
  if (state.playing !== token) return;
  const u = new SpeechSynthesisUtterance(text);
  if (!state.voice) state.voice = pickVoice();
  if (state.voice) u.voice = state.voice;
  u.lang = "en-US";
  u.rate = rate;
  let started = false, settled = false, watch = null;
  const settle = (fn) => { if (settled) return; settled = true; clearTimeout(watch); fn(); };
  const retryOrFail = (why) => {
    if (state.playing !== token) return;
    if (attempt === 0) { setTimeout(() => speakBrowser(text, rate, token, 1), 250); return; }
    failSpeech(token, `浏览器的声音也没读出来（${why}）`);
  };
  u.onstart = () => {
    started = true;
    if (!token.startedAt) token.startedAt = performance.now();
    state.lastSpeech = { text, via: "browser", why: token.fallbackWhy || null };
  };
  u.onpause = () => { token.wasPaused = true; };
  u.onend = () => settle(() => {
    if (state.playing !== token) return;
    if (started) finished(token);
    else retryOrFail("没开始就结束了");
  });
  u.onerror = (e) => settle(() => retryOrFail(e.error || "出错"));
  setTimeout(() => {
    if (state.playing !== token || settled) return;
    if (speechSynthesis.paused) speechSynthesis.resume();
    speechSynthesis.speak(u);
    watch = setTimeout(() => {
      if (started || settled || state.playing !== token) return;
      settle(() => { speechSynthesis.cancel(); retryOrFail("一直没开始"); });
    }, 4000);
  }, attempt ? 0 : 60);
  updatePlayButton();
}

/* ---------- checking the model clips ---------- */

/* Texts whose server clip has been fetched, decoded and found to have sound;
   and those still broken after being made again (read by the browser's voice
   for the rest of this visit, without asking the server again). */
const clipOk = new Set();
const clipBad = new Map();
let decodeCtx = null;

/* Length and loudness of an audio clip; null when this browser cannot decode it. */
async function analyzeClip(blob) {
  try {
    decodeCtx = decodeCtx || new OfflineAudioContext(1, 1, 44100);
    const buf = await decodeCtx.decodeAudioData(await blob.arrayBuffer());
    const data = buf.getChannelData(0);
    const win = Math.max(1, Math.round(buf.sampleRate * 0.02));
    let peak = 0, loudest = 0;
    for (let i = 0; i < data.length; i += win) {
      let sum = 0;
      const end = Math.min(data.length, i + win);
      for (let j = i; j < end; j++) {
        const v = data[j];
        sum += v * v;
        if (v > peak) peak = v; else if (-v > peak) peak = -v;
      }
      loudest = Math.max(loudest, Math.sqrt(sum / (end - i)));
    }
    return { duration: buf.duration, peak, loudest };
  } catch {
    return null;
  }
}

/* What is wrong with a clip, in words; null when it is fine or could not be judged. */
function clipProblem(a) {
  if (!a) return null;
  if (a.duration < 0.25) return `只有 ${a.duration.toFixed(2)} 秒`;
  if (a.loudest < 0.01) return "几乎没有声音";
  return null;
}

async function fetchClip(text) {
  const r = await fetch(ttsUrl(text));
  if (r.status === 401) { location.href = "/login"; throw new Error("需要重新登录"); }
  if (!r.ok) {
    const msg = (await r.json().catch(() => ({}))).error || `HTTP ${r.status}`;
    throw new Error(`服务器没生成出来（${msg}）`);
  }
  const blob = await r.blob();
  const info = await analyzeClip(blob);
  return { blob, info, problem: clipProblem(info) };
}

/* A clip that has been checked. A silent or truncated one is dropped on the
   server and made once more; if that is broken too, `problem` says so. */
async function goodClip(text) {
  let c = await fetchClip(text);
  for (let tries = 0; c.problem && tries < 1; tries++) {
    reportClient("bad_clip", text, `${c.problem}${c.info ? `, ${c.info.duration.toFixed(2)} s` : ""}`);
    await dropClip(text);
    c = await fetchClip(text);
  }
  if (c.problem) { await dropClip(text); clipBad.set(text, c.problem); }
  else { clipOk.add(text); clipBad.delete(text); }
  return c;
}

function dropClip(text) {
  clipOk.delete(text);
  return fetch(ttsUrl(text), { method: "DELETE" }).catch(() => {});
}

/* Problems only the page can see go to the server log too. */
function reportClient(event, text, detail) {
  fetch("/api/client-log", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ event, text, detail }),
  }).catch(() => {});
}

/* kind: "sentence", "phrase" (the expression) or "word".
   opts.browser: use the browser's voice even when a natural voice is set up.
   Returns a promise of "ended", "stopped" or "failed" (see finished()). */
function speak(text, kind = "sentence", opts = {}) {
  stopSpeech();
  const token = { text, kind };
  const done = new Promise((resolve) => { token.resolve = resolve; });
  state.playing = token;
  updatePlayButton();
  if (state.tts && !opts.browser) speakServer(text, kind, token);
  else speakBrowser(text, browserRate(kind), token);
  return done;
}

function useBrowserVoice(text, kind, token, why) {
  if (state.playing !== token) return;
  state.ttsFailed = true;
  token.fallbackWhy = why;
  console.warn(`model audio for "${text}": ${why}; using the browser voice`);
  reportClient("tts_fallback", text, why);
  toast(`标准音有问题（${why}），这次用浏览器的声音读`, 3500);
  speakBrowser(text, browserRate(kind), token);
}

async function speakServer(text, kind, token) {
  let src = ttsUrl(text), objectUrl = null;
  if (clipBad.has(text)) { useBrowserVoice(text, kind, token, clipBad.get(text)); return; }
  if (!clipOk.has(text)) {
    // first time this clip is played on this page: listen to it before trusting it
    let c = null;
    try { c = await goodClip(text); } catch (e) { useBrowserVoice(text, kind, token, e.message); return; }
    if (state.playing !== token) return;
    if (c.problem) { useBrowserVoice(text, kind, token, c.problem); return; }
    objectUrl = URL.createObjectURL(c.blob);
    src = objectUrl;
  }
  if (state.playing !== token) return;
  const a = new Audio(src);
  const cleanup = () => { clearTimeout(watch); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  const fallback = (why) => {
    if (state.audio !== a) return;
    cleanup();
    a.pause();
    state.audio = null;
    clipOk.delete(text);
    useBrowserVoice(text, kind, token, why);
  };
  a.addEventListener("ended", () => { cleanup(); if (state.audio === a) finished(token); });
  a.addEventListener("playing", () => {
    if (!token.startedAt) token.startedAt = performance.now();
    state.ttsFailed = false;
    state.lastSpeech = { text, via: "server", why: null };
  });
  a.addEventListener("pause", () => { if (!a.ended) token.wasPaused = true; });
  a.addEventListener("play", updatePlayButton);
  a.addEventListener("pause", updatePlayButton);
  a.addEventListener("error", () => fallback("播放器打不开这段音频"), { once: true });
  a.preservesPitch = true;
  a.playbackRate = state.slow && kind !== "word" ? 0.8 : 1.0;
  state.audio = a;
  // a clip that never starts (stalled download, a stuck player) must not hang the loop
  const watch = setTimeout(() => { if (!token.startedAt && !a.paused) fallback("一直没开始播放"); }, 8000);
  a.play().catch((e) => {
    if (e.name === "AbortError") return;
    fallback(e.name === "NotAllowedError" ? "浏览器不让自动播放，先点一下页面" : "播放失败");
  });
  updatePlayButton();
}

function browserRate(kind) {
  if (kind === "word") return state.slow ? 0.6 : 0.8;
  return state.slow ? 0.72 : 0.95;
}

/* Warm the audio cache one request at a time; a newer call cancels the older queue.
   Each clip is checked on the way, so a silent one is remade before it is needed. */
let prefetchGen = 0;

async function warm(texts) {
  const gen = ++prefetchGen;
  for (const t of texts) {
    if (gen !== prefetchGen || state.ttsFailed) return;
    if (clipOk.has(t) || clipBad.has(t)) continue;
    try { await goodClip(t); } catch { /* the reading itself will say so */ }
  }
}

function prefetch() {
  const s = state.session;
  if (!s) return;
  const nextQ = s.queue[s.pos + 1];
  if (nextQ) loadZh(state.byId.get(nextQ.id));
  if (!state.tts || state.ttsFailed) return;
  const texts = [];
  for (const d of [0, 1]) {
    const q = s.queue[s.pos + d];
    const item = q && (q.word ? null : state.byId.get(q.id));
    if (item) texts.push(item.example);
    else if (q && q.word) texts.push(q.word);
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
  const cur = (state.voice || pickVoice() || {}).name;
  sel.innerHTML = voices.map((v) =>
    `<option value="${escapeHtml(v.name)}">${escapeHtml(v.name)} (${v.lang})</option>`).join("");
  if (cur) sel.value = cur;
}

/* ---------- sound effects (synthesised, no files) ---------- */

let fxCtx = null;

function tone(freq, start, dur, gain = 0.08, type = "sine") {
  if (!state.soundFx) return;
  try {
    fxCtx = fxCtx || new (window.AudioContext || window.webkitAudioContext)();
    const t0 = fxCtx.currentTime + start;
    const o = fxCtx.createOscillator();
    const g = fxCtx.createGain();
    o.type = type;
    o.frequency.value = freq;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(gain, t0 + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g).connect(fxCtx.destination);
    o.start(t0);
    o.stop(t0 + dur + 0.05);
  } catch { /* ignore */ }
}

const fx = {
  recStart: () => tone(880, 0, 0.12, 0.05),
  pass: () => { tone(1046.5, 0, 0.18); tone(1318.5, 0.09, 0.25); },
  combo: (n) => { const f = 880 * Math.pow(1.06, Math.min(n, 10)); tone(f, 0, 0.12); tone(f * 1.25, 0.08, 0.2); },
  stageUp: () => [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => tone(f, i * 0.09, 0.3, 0.09, "triangle")),
  badge: () => [783.99, 1046.5, 1318.5, 1568].forEach((f, i) => tone(f, i * 0.07, 0.35, 0.07, "triangle")),
};

/* ---------- celebrations ---------- */

/* Shown next to the score, below the controls, so it never covers the sentence
   and the words marked red in it. */
function celebrate(text, big = false) {
  const el = $("result-badge");
  el.textContent = text;
  el.className = "result-badge" + (big ? " big" : "");
  el.hidden = false;
  void el.offsetWidth;          // restart the animation
  el.classList.add("show");
  if (big) confetti();
}

function confetti() {
  const c = $("confetti");
  const ctx = c.getContext("2d");
  c.width = innerWidth; c.height = innerHeight;
  const colors = ["#e8b931", "#0f6b5c", "#f3dfa2", "#d4900f", "#7cc4b2", "#c2410c"];
  const parts = Array.from({ length: 140 }, (_, i) => {
    const left = i % 2 === 0;
    return {
    x: left ? -10 : innerWidth + 10, y: innerHeight * (0.75 + Math.random() * 0.2),
    vx: (left ? 1 : -1) * (4 + Math.random() * 8), vy: -Math.random() * 12 - 6,
    r: 4 + Math.random() * 5, a: Math.random() * Math.PI, va: (Math.random() - 0.5) * 0.3,
    c: colors[Math.floor(Math.random() * colors.length)],
    };
  });
  const t0 = performance.now();
  c.hidden = false;
  (function frame(t) {
    ctx.clearRect(0, 0, c.width, c.height);
    for (const p of parts) {
      p.vy += 0.35; p.x += p.vx; p.y += p.vy; p.a += p.va; p.vx *= 0.99;
      ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.a);
      ctx.fillStyle = p.c; ctx.fillRect(-p.r / 2, -p.r / 4, p.r, p.r / 2);
      ctx.restore();
    }
    if (t - t0 < 2200) requestAnimationFrame(frame);
    else { ctx.clearRect(0, 0, c.width, c.height); c.hidden = true; }
  })(t0);
}


/* ---------- streak & header ---------- */

function renderStreak(n) {
  const el = $("streak-chip");
  el.textContent = n ? `🔥 ${n} day streak` : "🔥 Start a streak today";
  el.classList.toggle("lit", n > 0);
}

/* ---------- map ---------- */

function tileClass(item) {
  const cls = ["tile", "s" + item.stage];
  if (item.stage === 0 && item.attempts) cls.push("tried");
  return cls.join(" ");
}

function renderMap(el) {
  const bySection = new Map(state.sections.map((s) => [s.number, []]));
  for (const i of state.items) (bySection.get(i.section) || []).push(i);
  el.innerHTML = state.sections.map((s) => {
    const list = bySection.get(s.number) || [];
    const lit = list.filter((i) => i.stage >= 2).length;
    return `<div class="map-row">
      <span class="map-label" title="${escapeHtml(s.title)}">${s.number}. ${escapeHtml(s.title.split(" — ")[0])}<small>${lit}/${list.length}</small></span>
      <div class="tiles">${list.map((i) =>
        `<button class="${tileClass(i)}" data-id="${i.id}" title="${escapeHtml(i.expression)} · ${stageLabel(i.stage)}"></button>`).join("")}</div>
    </div>`;
  }).join("");
}

function renderLegend(el) {
  el.innerHTML = [0, 1, 2].map((s) =>
    `<span><i class="tile s${s}"></i>${stageLabel(s)}</span>`).join("") +
    `<span class="muted"><i class="tile s3"></i>★★★ 以上 v0.4 开放</span>`;
}

/* ---------- home ---------- */

function todayKey() {
  return state.today ? state.today.day : "";
}

function todayQuery(extra) {
  // the sentence library's rounds: fixed size, no settings (docs/UNITS.md, section 46)
  const q = new URLSearchParams();
  if (extra) q.set("extra", extra);
  const s = q.toString();
  return "/api/today" + (s ? "?" + s : "");
}

async function loadToday() {
  await flushActivity();
  const extra = store.get("extra." + todayKey(), 0);
  const nextP = api("/api/next").catch(() => null);
  state.today = await api(todayQuery(extra));
  state.next = await nextP;
  // the extra count belongs to the day it was asked on
  const kept = store.get("extra." + state.today.day, 0);
  if (kept !== extra) state.today = await api(todayQuery(kept));
  renderStreak(state.today.streak);
}

const ANSWER_KINDS = { behavioural: "行为面试题", design: "系统设计题", card: "讲卡片" };

function quickWhat(n) {
  return n.quick ? `${n.quick.title}${n.quick.part === "retest" ? " · 复测" : ""}` : "";
}

function answerWhat(n) {
  const a = (n.answer || [])[0];
  return a ? `${ANSWER_KINDS[a.kind] || ""}${a.part === "retest" ? " · 复测" : ""}` : "";
}

/* Today (docs/UNITS.md, section 59; layout: docs/design/today-reference.png). Every number
   on it comes from /api/home, which reads saved records only. */
const HOME_KIND = { behavioural: "Behavioural", design: "System design", card: "Design walkthrough" };

function greeting(d = new Date()) {
  const h = d.getHours();
  return h < 5 ? "Good evening." : h < 12 ? "Good morning." : h < 18 ? "Good afternoon." : "Good evening.";
}

function levelHtml(L) {
  if (!L.ready) {
    const left = Math.max(0, L.needed - L.answers);
    return `<p class="level-big muted">—</p><p class="level-name">Estimating your level</p>` +
      `<p class="level-note">${left} more practice round${left === 1 ? "" : "s"} needed</p>` +
      (L.unscored ? `<p class="level-note">${L.unscored} earlier answer${L.unscored === 1 ? "" : "s"} can be scored in My Progress</p>` : "");
  }
  return `<p class="level-big">Level ${L.level}</p><p class="level-name">${escapeHtml(L.level_name)}</p>`;
}

function barRow(label, value, pct, marker) {
  const mark = marker !== undefined ? `<i class="bar-marker" style="left:${marker}%" title="C1"></i>` : "";
  return `<div class="jbar"><div class="jbar-head"><span>${label}</span><b>${value}</b></div>` +
    `<div class="jbar-track"><i style="width:${Math.max(0, Math.min(100, pct))}%"></i>${mark}</div></div>`;
}

function topicCard(t) {
  const state = t.learned ? `${t.learned} learned` : t.started ? `${t.started} practised` : "Not started";
  const due = t.due ? ` · ${t.due} due for retest` : "";
  const what = [t.quick ? `${t.quick} quick group${t.quick > 1 ? "s" : ""}` : "", t.full ? `${t.full} full answer${t.full > 1 ? "s" : ""}` : ""]
    .filter(Boolean).join(" · ") || "No questions yet";
  return `<button class="topic-card" data-topic="${escapeHtml(t.topic)}" ${t.total ? "" : "disabled"}>
      <span class="topic-name">${escapeHtml(t.topic)}</span>
      <span class="topic-what">${what}</span>
      <span class="topic-state">${t.total ? state + due : "Questions to be added"}</span>
      <span class="topic-track"><i style="width:${t.total ? Math.round(100 * t.learned / t.total) : 0}%"></i></span>
    </button>`;
}

async function renderHome() {
  let h;
  try { h = await api("/api/home"); } catch (e) { toast(e.message); return; }
  state.home = h;
  renderStreak(h.streak);
  const now = new Date();
  $("home-date").textContent = now.toLocaleDateString("en-CA", { weekday: "long", month: "long", day: "numeric" });
  $("home-greeting").textContent = greeting(now);

  const L = h.level;
  $("journey-level").innerHTML = levelHtml(L);
  const bars = [];
  if (L.ready) {
    bars.push(barRow(`Estimated speaking score <small>· C1 starts at ${L.target_score}</small>`,
      `${L.score}${L.to_target ? ` · ${L.to_target} to C1` : " · C1 ✓"}`, L.score, L.target_score));
  }
  bars.push(barRow(`Question bank learned <small>· answered well cold, twice, days apart</small>`,
    `${h.bank.learned} / ${h.bank.total} · ${h.bank.pct}%`, h.bank.pct));
  $("journey-bars").innerHTML = bars.join("") + `<p class="jnote">${L.ready
    ? `Based on your last ${L.based_on} practice rounds (a quick-question group or a full answer each count once), rated against CEFR descriptors for fluency, coherence, vocabulary and grammar.${L.start_score ? ` You started at ${L.start_score}.` : ""} Pronunciation is not included yet.`
    : "Your level is estimated from your answers, rated against CEFR descriptors. A quick-question group or a full answer each count once; it appears after 3."}</p>`;
  const canGo = !!(h.recommendation || h.quick);
  $("btn-continue").disabled = !canGo;
  $("btn-continue").textContent = canGo ? "Continue learning →" : "All caught up";

  const r = h.recommendation;
  $("home-rec").innerHTML = r ? `<p class="card-kicker">Today's recommendation</p>
      <h3>${escapeHtml(r.topic || HOME_KIND[r.kind] || "")} · Full answer${r.part === "retest" ? " · retest" : ""}</h3>
      <p class="card-text">${r.part === "retest"
        ? "A retest: this question is back. Answer it cold, without notes, and see if last time's fixes stuck."
        : "A new question. Listen to it (the text stays hidden), answer aloud for one to two minutes, then fix one thing and try again."}</p>
      <div class="card-actions"><button class="btn" id="btn-rec-start">Start ${r.minutes}-min practice</button>
      ${h.quick ? `<button class="link-btn" id="btn-rec-quick">or ${h.quick.minutes} min of quick questions · ${escapeHtml(h.quick.title)}${h.quick.part === "retest" ? " (retest)" : ""}</button>` : ""}</div>`
    : `<p class="card-kicker">Today's recommendation</p><h3>Nothing due right now</h3>
      <p class="card-text">${h.quick ? "Full answers are all caught up. You can do a quick-question group." : "Retests come back on their own when they are due. The sentence library is open any time."}</p>
      ${h.quick ? `<div class="card-actions"><button class="btn" id="btn-rec-quick">Start ${h.quick.minutes}-min quick questions</button></div>` : ""}`;

  const imp = h.improvement;
  $("home-improve").innerHTML = imp ? `<p class="card-kicker">Your recent improvement</p>
      <h3>Fixes that stuck</h3>
      <p class="big-number">${imp.fixed} / ${imp.of} <small>marked points said right in retests</small></p>
      <p class="card-text">From your last ${imp.retests} retest${imp.retests > 1 ? "s" : ""}: what was marked before, said correctly when the question came back days later.</p>`
    : `<p class="card-kicker">Your recent improvement</p><h3>No retests yet</h3>
      <p class="card-text">Three days after you practise a question, it comes back. This card will show whether the fixes stuck — measured, not guessed.</p>`;

  $("home-topics").innerHTML = h.topics.map(topicCard).join("");
  $("home-foot").textContent = h.last_practice
    ? `Last practice: ${new Date(h.last_practice).toLocaleDateString("en-CA", { month: "short", day: "numeric" })}${h.done ? " · today counts ✓" : ""}` : "";
}

/* Learning Path: the topics with their real counts; a topic opens the Practice library on it. */
async function renderPath() {
  let h = state.home;
  try { h = await api("/api/home"); state.home = h; } catch (e) { if (!h) { toast(e.message); return; } }
  $("path-topics").innerHTML = h.topics.map(topicCard).join("");
}

function openTopic(topic) {
  switchView("practice-bank");
  const sel = $("practice-topic");
  if (sel) { sel.value = topic; sel.dispatchEvent(new Event("change")); }
}

/* ---------- today's practice (docs/UNITS.md, sections 43 and 52) ----------
   mode "quick": one Part 1 group; "answer": one Part 2 question as a loop; "both":
   the group, then the question. Then a short summary that offers one more of the
   same. Leaving (Esc) goes home. */
async function startDaily(mode = "both") {
  state.session = null;
  let n;
  try { n = await api("/api/next"); } catch (e) { toast(e.message); return; }
  state.next = n;
  const day = { mode, quick: [], answers: [] };
  const doQuick = mode !== "answer" && n.quick;
  const doAnswer = mode !== "quick" && (n.answer || []).length;
  if (!doQuick && !doAnswer) {
    switchView("home");
    toast(mode === "quick" ? "快问快答都练完了" : mode === "answer" ? "完整回答都练完了" : "题库练完了，可以去句子库");
    return;
  }
  if (doQuick && typeof runQuickGroup === "function") {
    day.quick = await runQuickGroup(n.quick);
    if (quick.left || state.view !== "answer") { await dailyDone(day); switchView("home"); return; }
  }
  if (doAnswer && typeof runAnswers === "function") {
    day.answers = await runAnswers(n.answer);
    if (ans.left || state.view !== "answer") { await dailyDone(day); switchView("home"); return; }
  }
  await dailyDone(day);
  showDailySummary(day);
}

async function dailyDone(day) {
  if (!day.quick.length && !day.answers.length) return;
  try { renderStreak((await api("/api/day-done", { method: "POST" })).streak); } catch { /* not counted, then */ }
}

function showDailySummary(day) {
  stopSpeech();
  switchView("summary");
  $("sum-title").textContent = day.mode === "quick" ? "这一组练完了 🎉" : day.mode === "answer" ? "这一道练完了 🎉" : "今天的练习完成了 🎉";
  $("sum-sub").textContent = "过几天这些题会回来复测，到时候什么都不看再答一次。";
  const stats = [];
  if (day.quick.length) {
    const said = day.quick.filter((a) => !a.missed);
    const ok = day.quick.filter((a) => a.res && a.res.judge && a.res.judge.content_ok).length;
    const avg = said.length ? said.reduce((x, a) => x + a.reaction, 0) / said.length : null;
    stats.push(["快问快答", `${ok} / ${day.quick.length} 答到点`, avg !== null ? `平均 ${avg.toFixed(1)} 秒开口` : ""]);
  }
  for (const r of day.answers) {
    const fixed = r.fixed ? r.fixed.filter(Boolean).length : null;
    stats.push(["完整回答", ANSWER_KINDS[r.kind] || r.id,
      r.marks.length ? (fixed === null ? `标了 ${r.marks.length} 处` : `标了 ${r.marks.length} 处，重答改对 ${fixed} 处`) : (r.passed ? "过关，没有要改的" : "")]);
  }
  $("sum-stats").innerHTML = stats.map(([k, v, note]) =>
    `<div class="stat"><span>${k}</span><b>${escapeHtml(v)}</b>${note ? `<small>${escapeHtml(note)}</small>` : ""}</div>`).join("");
  const marks = day.answers.flatMap((r) => r.marks.map((m, i) => ({ ...m, ok: r.fixed ? !!r.fixed[i] : null })));
  const best = $("sum-best");
  if (marks.length) {
    best.hidden = false;
    best.innerHTML = `<h2>这次标出来的地方</h2>${marks.map((m) => `<div class="sum-mark">
        ${m.said ? `<p class="fb-said">${m.ok === null ? "" : m.ok ? "✓ " : "✗ "}${diffHtml(m.said, m.better)}</p>` : ""}
        <p class="fb-better">${escapeHtml(m.better)} <button class="btn small ans-play" data-say="${escapeHtml(m.better)}" title="听一下">🔊</button></p>
      </div>`).join("")}`;
  } else best.hidden = true;
  $("sum-ups").hidden = true;
  $("sum-badges").hidden = true;
  const primary = $("btn-sum-primary");
  const more = $("btn-sum-more");
  if (day.mode === "quick") {
    primary.textContent = "再来一组";
    primary.onclick = () => startDaily("quick");
    more.textContent = "答一道完整的";
    more.onclick = () => startDaily("answer");
  } else {
    primary.textContent = "再来一道";
    primary.onclick = () => startDaily("answer");
    more.textContent = "来一组快问快答";
    more.onclick = () => startDaily("quick");
  }
  more.hidden = false;
}

/* ---------- the sentence library (docs/UNITS.md, section 46) ---------- */

/* What a practice-more round holds, in a line. */
function extraPlan(x) {
  const c = x.counts;
  const parts = [];
  if (c.upgrade) parts.push(`${c.upgrade} 句练过就能升到 ★★`);
  if (c.weak) parts.push(`${c.weak} 句还没达标`);
  if (c.polish) parts.push(`${c.polish} 句分数偏低的再巩固`);
  return "系统已经挑好了：" + parts.join("，") + "。";
}

/* Practise more once the day's rounds are done: the round the server picked. */
async function startExtra() {
  await loadToday();
  const x = state.today.extra_round;
  if (!x || !x.queue.length) { toast("没有可以加练的句子"); return; }
  startSession({ mode: "extra", queue: x.queue.map((q) => ({ ...q })), pos: 0 });
}

async function moreRound() {
  const k = "extra." + todayKey();
  store.set(k, store.get(k, 0) + ((state.today && state.today.new_per_day) || 8));
  await loadToday();
  if (state.today.queue.length) startToday();
  else { toast("没有更多新句了"); }
}

/* A shadowing round from the library: due sentences and new ones, else more. */
async function startShadow() {
  await loadToday();
  const t = state.today;
  if (t.queue.length) startToday();
  else if (t.new_left) moreRound();
  else if (t.extra_round && t.extra_round.queue.length) startExtra();
  else toast("所有句子都学过了，复习会按时间自动出现");
}

/* A recall round from the library: reviews, interaction expressions, the current unit. */
async function startUnits() {
  try { state.recallNext = await api("/api/recall-next"); } catch (e) { toast(e.message); return; }
  const n = state.recallNext;
  if (!n.queue.length) { toast("现在没有要回忆的句子"); return; }
  startSession({ mode: "units", queue: n.queue.map((q) => ({ ...q })), pos: 0, wasDone: true });
}

function startToday() {
  if (!state.today || !state.today.queue.length) return;
  startSession({ mode: "today", queue: state.today.queue.map((q) => ({ ...q })), pos: 0, wasDone: !!state.today.done });
}

function startFree(sectionNumber, startId) {
  const queue = state.items.filter((i) => i.section === sectionNumber).map((i) => ({ id: i.id, kind: "free" }));
  if (!queue.length) return;
  const pos = Math.max(0, queue.findIndex((q) => q.id === startId));
  startSession({ mode: "free", section: sectionNumber, queue, pos });
}

/* Practise a given list of sentences, starting at `startId`. */
function startList(ids, startId, label) {
  const queue = ids.map((id) => ({ id, kind: "free" }));
  if (!queue.length) return;
  const at = Math.max(0, ids.indexOf(startId));
  startSession({ mode: "list", label, queue: [...queue.slice(at), ...queue.slice(0, at)], pos: 0 });
}

/* Drill all problem words one at a time, starting at `fromWord`. */
const DRILL_SIZE = 10;   // words in one drill round

/* Drill up to 10 due words, starting at `fromWord`; a resting word on its own. */
function startDrill(fromWord) {
  const due = state.dueWords || [];
  let words;
  if (fromWord && !due.includes(fromWord)) {
    words = [fromWord];
  } else {
    const at = Math.max(0, due.indexOf(fromWord));
    words = [...due.slice(at), ...due.slice(0, at)].slice(0, DRILL_SIZE);
  }
  const queue = words.map((w) => ({ id: "w:" + w, word: w, kind: "drill" }));
  if (!queue.length) return;
  startSession({ mode: "drill", queue, pos: 0 });
}

/* IPA of a word, fetched once. */
const ipaCache = new Map();
function loadIpa(word) {
  const key = norm(word);
  if (!ipaCache.has(key)) {
    ipaCache.set(key, api(`/api/ipa/${encodeURIComponent(word)}`).then((r) => r.ipa).catch(() => null));
  }
  return ipaCache.get(key);
}

/* A problem word dressed as a practice item, with the sentences it comes from. */
const wordItems = new Map();
function wordItem(word) {
  if (!wordItems.has(word)) {
    const contexts = state.items.filter((i) => tokens(i.example).some((tok) => norm(tok) === word));
    // the word as written in the sentences (DeepFM, not deepfm)
    const written = contexts.length
      ? tokens(contexts[0].example).find((tok) => norm(tok) === word) : word;
    wordItems.set(word, { id: "w:" + word, isWord: true, word: written, example: written, expression: written, contexts });
  }
  return wordItems.get(word);
}

function startSession(s) {
  state.session = {
    ...s,
    done: new Set(),         // ids passed or attempted in this session
    passed: new Set(),
    requeued: new Set(),
    firstTry: new Map(),     // id → passed on its first scored try in this session
    stageUps: [],
    badges: [],
    combo: 0,
    bestCombo: 0,
    started: Date.now(),
    main: s.queue.length,    // the round as planned; never changes
  };
  switchView("practice");
  renderCard();
  maybeAuto();
}

function current() {
  const s = state.session;
  if (!s) return null;
  const q = s.queue[s.pos];
  if (!q) return null;
  return q.word ? wordItem(q.word) : state.byId.get(q.id);
}

function currentKind() {
  const s = state.session;
  return s && s.queue[s.pos] ? s.queue[s.pos].kind : "";
}

function go(delta) {
  const s = state.session;
  if (!s || state.recording) return;
  cancelAuto();
  stopSpeech();
  const next = s.pos + delta;
  if (next < 0) return;
  if (next >= s.queue.length) { finishSession(true); return; }
  s.pos = next;
  if (next === s.main && s.queue.length > s.main && delta > 0) {
    toast(`这一组 ${s.main} 句练完了，最后把没过的 ${s.queue.length - s.main} 句再过一遍`, 3500);
  }
  renderCard();
  maybeAuto();
}

/* ---------- practice card ---------- */

const KIND_LABEL = { review: "复习", new: "新学", weak: "回炉", again: "再练一次", free: "自由练习", recall: "回忆" };

function renderRunbar() {
  const s = state.session;
  const n = s.main;
  const extra = s.queue.length - n;
  const counter = $("counter");
  if (s.pos < n) {
    // the planned round: fixed total; sentences to retry are shown apart
    counter.innerHTML = `${s.pos + 1} / ${n}` +
      (extra ? ` <small class="retry-count">待再练 ${extra}</small>` : "");
    $("run-progress").style.width = `${(s.pos / n) * 100}%`;
    $("run-progress").classList.remove("retry");
  } else {
    counter.innerHTML = `${n} / ${n} <small class="retry-count on">再练 ${s.pos - n + 1}/${extra}</small>`;
    $("run-progress").style.width = "100%";
    $("run-progress").classList.add("retry");
  }
  let label = "今日练习";
  if (s.mode === "free") {
    const sec = state.sections.find((x) => x.number === s.section);
    label = `自由练习 · 第 ${s.section} 节${sec ? " " + sec.title.split(" — ")[0] : ""}`;
  } else if (s.mode === "drill") label = s.tail ? "顺手练几个问题词" : "问题词单练";
  else if (s.mode === "extra") label = "加练";
  else if (s.mode === "list") label = s.label;
  else if (s.mode === "units") label = "闯关";
  $("run-label").textContent = label;
  renderAutoButton();
}

function renderCombo() {
  const s = state.session;
  const el = $("combo");
  el.hidden = !s || s.combo < 2;
  if (s) el.textContent = `一次过 ×${s.combo}`;
}

function renderStage(item) {
  const st = $("stage");
  st.textContent = stageLabel(item.stage);
  st.dataset.stage = item.stage;
  $("next-step").textContent = nextStep(item);
  $("history").textContent = item.attempts
    ? `练过 ${item.attempts} 次 · 最好 ${item.best} · 上次 ${item.last}`
    : "";
}

function renderCard() {
  const item = current();
  hideResult();
  resetMine();
  state.visitTries = 0;
  state.idleReason = null;
  state.zhOpen = false;
  renderZh();
  renderRunbar();
  renderCombo();
  if (!item) return;
  $("card").classList.toggle("word-mode", !!item.isWord);
  $("word-card").hidden = !item.isWord;
  if (item.isWord) { renderWordCard(item); $("card").classList.remove("recall-mode"); $("recall").hidden = true; return; }
  const kind = currentKind();
  const q = state.session.queue[state.session.pos];
  const k = $("kind");
  k.textContent = q.part === "review" ? "待复习" : q.part === "interaction" && kind === "new" ? "互动表达" : KIND_LABEL[kind] || "";
  k.dataset.kind = kind;
  state.recall = kind === "recall" ? {
    item, q, hint: 1, tryNo: 1, revealed: false, unheard: 0,
    k: q.card || 0, cards: q.cards || 1, text: q.text || item.example, phrases: q.phrases || item.phrases || [],
  } : null;
  $("card").classList.toggle("recall-mode", !!state.recall);
  $("recall").hidden = !state.recall;
  if (state.recall) renderRecall();
  $("section-label").textContent = `${item.section}. ${item.section_title.split(" — ")[0]}`;
  $("category").textContent = item.category;
  renderWords($("expression-text"), item.expression, null, null);
  $("stress").textContent = item.stress ? `重音：${item.stress}` : "";
  $("meaning").textContent = item.meaning;
  renderZhSentence(item);
  $("note").innerHTML = item.note ? escapeHtml(item.note).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>") : "";
  renderSentence(item, null);
  renderStage(item);
  setAutoState(state.auto ? "" : state.recall ? "手动模式：R 录音，用英文说出上面的意思；H 看答案" : "手动模式：空格听，R 录音，→ 下一句");
  prefetch();
}

/* ---------- recall (level 2, docs/UNITS.md) ----------
   A card is one piece of a sentence (units.cards_of). On screen: the Chinese of
   the piece, nothing else. Stuck: H (or 10 s of silence) shows the answer, reads
   it, hides it, and asks once more. Said: what was said is transcribed in pieces
   while speaking, the AI judge scores the meaning and writes the corrections,
   which are shown marked on the user's own words. */

function recallActive() {
  const R = state.recall;
  return !!R && R.item === current();
}

/* The answer is hidden: nothing may read it out. */
function recallHidden() {
  return recallActive() && !state.recall.revealed;
}

const cardZh = new Map();
function loadCardZh(item, k) {
  const key = `${item.id}#${k}`;
  if (!cardZh.has(key)) {
    cardZh.set(key, api(`/api/translation/${item.id}?card=${k}`).then((r) => r.zh).catch(() => null));
  }
  return cardZh.get(key);
}

function renderRecall() {
  const R = state.recall, item = R.item, q = R.q;
  const piece = R.cards > 1 ? ` · 第 ${R.k + 1} 段 / 共 ${R.cards} 段` : "";
  $("recall-where").textContent = (q.unit === "interaction"
    ? `互动表达 · 第 ${q.pos} 句 / 共 ${q.of} 句` : `第 ${q.unit.slice(1)} 单元 · 第 ${q.pos} 句 / 共 ${q.of} 句`) + piece;
  $("recall-prev").hidden = true;
  $("recall-hints").innerHTML = "";
  // the interviewer's line comes before the sentence: with its first piece only
  $("recall-asked").hidden = !(item.interviewer && R.k === 0);
  $("asked-text").hidden = true;
  $("asked-text").textContent = item.interviewer || "";
  $("recall-answer").hidden = true;
  $("btn-hint").hidden = false;
  $("btn-hint").innerHTML = "看答案 <kbd>H</kbd>";
  $("recall-prompt-label").textContent = "要说的意思";
  $("recall-prompt-zh").textContent = R.cards > 1 ? "…" : item.meaning || "…";
  loadCardZh(item, R.k).then((zh) => { if (state.recall === R) $("recall-prompt-zh").textContent = zh || item.meaning || ""; });
  $("combo").hidden = true;
  // the next card's Chinese, so it is there when it comes up
  const s = state.session, nq = s && s.queue[s.pos + 1];
  const nextItem = nq && state.byId.get(nq.id);
  if (nq && nq.kind === "recall" && nextItem) loadCardZh(nextItem, nq.card || 0);
}

function markPhrases(text, phrases, hits) {
  let html = escapeHtml(text);
  (phrases || []).forEach((p, i) => {
    const e = escapeHtml(p).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const cls = hits ? (hits[i] ? "hit" : "miss") : "key";
    html = html.replace(new RegExp(e, "i"), (m) => `<mark class="${cls}">${m}</mark>`);
  });
  return html;
}

/* What was said, with the changes that make it right marked on it. */
function diffHtml(said, corrected) {
  return wordDiff(said, corrected).map((o) => {
    const t = escapeHtml(o.words.join(" "));
    if (o.op === "del") return `<del>${t}</del>`;
    if (o.op === "ins") return `<ins>${t}</ins>`;
    return t;
  }).join(" ");
}

function hasChanges(said, corrected) {
  return wordDiff(said, corrected).some((o) => o.op !== "eq");
}

function setAnswer(html) {
  const R = state.recall;
  R.revealed = true;
  $("btn-hint").hidden = true;
  $("asked-text").hidden = false;
  $("recall-answer").hidden = false;
  $("recall-sentence").innerHTML = html;
  $("recall-phrases").innerHTML = "";
  $("recall-zh").textContent = "";
  $("recall-ref").textContent = "";
}

/* Stuck: show the answer and read it, then hide it and say it again (practice, not a pass). */
async function peekAnswer() {
  const R = state.recall;
  if (!recallActive() || R.revealed || R.finished || R.tryNo === 2) return;
  R.hint = 3;
  R.tryNo = 2;
  R.sayText = R.text;
  if (state.recording) discardRecording();
  setAnswer(`<div class="recall-verdict again">看一眼答案，听一遍，然后藏起来自己说</div>` + markPhrases(R.text, R.phrases));
  R.secondPending = true;
  await secondTry();
}

/* The answer after a try: the verdict, what was said with its corrections, why. */
function renderFeedback(R, said, res, local, timing) {
  const J = res && res.judge;
  const passed = res && res.passed;
  const verdict = passed ? ["pass", "过关 ✓"]
    : R.tryNo === 2 ? ["again", "这次算练过，明天再来"]
    : ["again", "意思还没说全，看一下怎么说"];
  const parts = [`<div class="recall-verdict ${verdict[0]}">${verdict[1]}${J ? `<span class="scores">意思 ${J.meaning} · 表达 ${J.expression ?? "—"}</span>` : ""}</div>`];
  if (J) {
    const changed = hasChanges(said, J.corrected);
    parts.push(`<div class="fb-row"><span class="fb-label">你说的</span><span class="fb-said">${changed ? diffHtml(said, J.corrected) : escapeHtml(said) + " ✓"}</span></div>`);
    if (changed) parts.push(`<div class="fb-row"><span class="fb-label">改好的</span><span class="fb-better">${escapeHtml(J.corrected)}</span></div>`);
    const tips = [...J.tips, J.phrase_note].filter(Boolean);
    if (tips.length) parts.push(`<ul class="fb-tips">${tips.map((t) => `<li>${escapeHtml(t)}</li>`).join("")}</ul>`);
  } else {
    parts.push(`<div class="fb-row"><span class="fb-label">你说的</span><span class="fb-said">${escapeHtml(said)}</span></div>`);
  }
  parts.push(`<div class="fb-row"><span class="fb-label">原句</span><span class="fb-orig">${markPhrases(R.text, R.phrases, J ? null : local.phraseHits)}</span></div>`);
  setAnswer(parts.join(""));
  const ref = [];
  if (res && res.judge_error) ref.push("AI 没判断出来，这次按短语比对");
  if (timing.pron !== null && timing.pron !== undefined) ref.push(`发音参考 ${timing.pron}`);
  if (timing.fluency !== null && timing.fluency !== undefined) ref.push(`流利度 ${timing.fluency}`);
  if (timing.totalMs) {
    ref.push(`说完 ${(timing.totalMs / 1000).toFixed(1)} 秒出结果（转写 ${(timing.textMs / 1000).toFixed(1)} 秒` +
      (timing.judgeMs ? `，判断 ${(timing.judgeMs / 1000).toFixed(1)} 秒）` : "）"));
  }
  $("recall-ref").textContent = ref.join(" · ");
  return { passed, J, changed: J ? hasChanges(said, J.corrected) : false };
}

/* Throw away a recording without scoring it (the answer was looked at). */
function discardRecording() {
  const rec = state.recording;
  if (!rec) return;
  rec.discard = true;
  stopRecording();
}

/* What was said: the pieces transcribed while speaking (OpenAI), else the whole
   recording, else Azure's text, else the browser's. Azure's unscripted scores
   come along, for reference only. */
async function scoreRecall(rec) {
  const azP = rec.azure ? finishAzureStream(rec.azure) : Promise.resolve(null);
  let text = null, engine = "browser";
  const p = rec.textPromise || rec.sttPromise;
  if (p) {
    text = await Promise.race([p, sleep(12000).then(() => null)]);
    if (text !== null) engine = "openai";
  }
  // Azure's scores are for reference only: with the text in hand, judging does not wait for them
  const az = text && text.trim() ? await Promise.race([azP, sleep(150).then(() => null)]) : await azP;
  if (!az && text && text.trim()) rec.azLater = azP;
  if ((!text || !text.trim()) && az && az.heard) { text = az.heard; engine = "azure"; }
  if ((!text || !text.trim()) && rec.recognition) {
    await Promise.race([rec.recogDone, sleep(1500)]);
    text = heardText(rec);
    engine = "browser";
  }
  return { text: (text || "").trim(), engine, pron: az ? az.pron : null, fluency: az ? az.fluency : null };
}

async function afterRecall(rec, r, stoppedAt) {
  const R = state.recall;
  const item = rec.item;
  const s = state.session;
  hideResult();
  if (!R || R.item !== item) return;
  if (!r.text) {
    R.unheard++;
    const again = rec.vadSpoke && R.unheard < 2;
    setAutoState(again ? "没识别出来，再说一次" : "没识别出来。按回车再试，或按 → 下一句", again ? "again" : "idle");
    if (again && state.auto && rec.gen === state.autoGen) autoLater(() => startRecording(), 1200);
    return;
  }
  const textMs = Math.round(performance.now() - stoppedAt);
  // what was said shows at once; the judge's verdict follows
  setAnswer(`<div class="recall-verdict">正在判断…</div><div class="fb-row"><span class="fb-label">你说的</span><span class="fb-said">${escapeHtml(r.text)}</span></div>`);
  setAutoState("正在判断…", "busy");
  const local = recallVerdict({ mode: R.phrases.length ? "phrases" : "sentence", phrases: R.phrases, example: R.text }, r.text);
  let res = null;
  try {
    res = await api("/api/recall-attempts", {
      method: "POST",
      body: JSON.stringify({
        item_id: item.id, card: R.k, hint: R.hint, try_no: R.tryNo, hits: local.hits, total: local.total,
        matched: local.matched, heard: r.text, pron: r.pron, fluency: r.fluency,
      }),
    });
  } catch (e) {
    toast("没保存上：" + e.message, 4000);
    res = { passed: recallPassed(R.hint, R.tryNo, local.matched), judge: null };
  }
  if (state.recall !== R) return;
  const totalMs = Math.round(performance.now() - stoppedAt);
  reportClient("score_timing", R.text, `回忆：停止后 ${(textMs / 1000).toFixed(2)} 秒出文字，${(totalMs / 1000).toFixed(2)} 秒出结果` +
    `${res.judge ? `（判断 ${(res.judge.ms / 1000).toFixed(2)} 秒）` : ""}，转写 ${rec.pieces || 0} 段边说边传`);
  const fb = renderFeedback(R, r.text, res, local, {
    pron: r.pron, fluency: r.fluency, totalMs, textMs, judgeMs: res.judge ? res.judge.ms : null,
  });
  if (rec.azLater) {
    rec.azLater.then((az) => {
      if (!az || state.recall !== R || az.pron === null) return;
      const el = $("recall-ref");
      el.textContent = [`发音参考 ${az.pron}`, az.fluency !== null ? `流利度 ${az.fluency}` : null, el.textContent]
        .filter(Boolean).join(" · ");
    });
  }
  if (s) {
    s.done.add(item.id + "#" + R.k);
    if (fb.passed) s.passed.add(item.id + "#" + R.k);
  }
  if (fb.passed) { fx.pass(); celebrate("过关 ✓"); }
  const manual = !state.auto || rec.gen !== state.autoGen;
  if (!fb.passed && R.tryNo === 1) {
    // say it again, from the corrected version (heard once, then hidden)
    R.tryNo = 2;
    R.secondPending = true;
    R.sayText = fb.J ? fb.J.corrected : R.text;
    setAutoState("看完按回车：听一遍改好的说法，然后藏起来再说一遍", "again");
    state.idleReason = "read";
    return;
  }
  R.finished = true;
  state.lastPassed = true;
  // something to read: wait for Enter; nothing to fix: straight on
  if (manual || fb.changed || !fb.passed) {
    setAutoState(fb.passed ? "过关 ✓ 看一下改法，按回车下一句" : "按回车下一句", fb.passed ? "pass" : "again");
    return;
  }
  setAutoState("过关 ✓ 马上下一句", "pass");
  autoLater(() => go(1), 1600);
}

/* Hear the answer (or the corrected version) once, then say it again with it hidden. */
async function secondTry() {
  const R = state.recall;
  if (!recallActive() || !R.secondPending || state.recording) return;
  cancelAuto();
  const gen = state.autoGen;
  R.secondPending = false;
  setAutoState("🔊 听一遍", "listen");
  const how = await speak(R.sayText || R.text, "sentence");
  if (gen !== state.autoGen || state.recall !== R) return;
  if (how === "failed") { setAutoState("没播出来。看一眼，准备好了按 R 再说一遍", "idle"); return; }
  $("recall-answer").hidden = true;
  $("asked-text").hidden = true;
  R.revealed = false;
  setAutoState("藏起来了，自己再说一遍", "busy");
  await sleep(500);
  if (gen !== state.autoGen || state.recall !== R) return;
  await startRecording();
}

/* Chinese of the example sentence: fetched once per sentence, kept by the server. */
function loadZh(item) {
  if (!state.translation || !item) return Promise.resolve(null);
  if (state.zh.has(item.id)) return Promise.resolve(state.zh.get(item.id));
  if (state.zhLoading.has(item.id)) return state.zhLoading.get(item.id);
  const p = api(`/api/translation/${item.id}`)
    .then((r) => { state.zh.set(item.id, r.zh); return r.zh; })
    .catch(() => null)
    .finally(() => state.zhLoading.delete(item.id));
  state.zhLoading.set(item.id, p);
  return p;
}

function renderZhSentence(item) {
  const el = $("zh-sentence");
  if (!state.translation) {
    el.textContent = "没有配置 OpenAI 密钥，暂时没有句子翻译。";
    el.classList.add("muted");
    return;
  }
  el.classList.remove("muted");
  if (state.zh.has(item.id)) { el.textContent = state.zh.get(item.id); return; }
  el.textContent = "翻译中…";
  loadZh(item).then((zh) => {
    if (current() !== item) return;
    el.textContent = zh || "这句的翻译没生成出来，换一句再回来会重试。";
  });
}

function renderWordCard(item) {
  const k = $("kind");
  k.textContent = "问题词";
  k.dataset.kind = "drill";
  const s = state.session;
  $("section-label").textContent = s.pos < s.main ? `${s.pos + 1} / ${s.main}` : "再练一遍";
  $("drill-word").textContent = item.word;
  const ipaEl = $("drill-ipa");
  ipaEl.textContent = "";
  loadIpa(item.word).then((ipa) => { if (current() === item) ipaEl.textContent = ipa || ""; });
  renderReps(item);
  const re = new RegExp(`(^|[^A-Za-z0-9'’-])(${item.word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})(?=[^A-Za-z0-9'’-]|$)`, "gi");
  $("contexts").innerHTML = item.contexts.length
    ? `<p class="hint">出现在这些句子里（点一句听整句）：</p>` + item.contexts.slice(0, 3).map((c) =>
        `<p class="context" data-id="${c.id}">${escapeHtml(c.example.replace(re, "$1\u0001$2\u0002"))
          .replace(/\u0001/g, "<b>").replace(/\u0002/g, "</b>")}</p>`).join("")
    : "";
  setAutoState(state.auto ? "" : "手动模式：空格听，R 录音，→ 下一个");
  prefetch();
}

function renderReps(item) {
  const s = state.session;
  const passed = s && s.passed.has(item.id);
  $("reps").innerHTML = (passed ? `<span class="passed">过 ✓</span>` : `说对一次就过 · 最多 ${WORD_TRIES} 次`) +
    (isTechnical(item.word) && !serverStt() ? `<small class="tech-note">这类术语浏览器拼不出来，听到你说了就算对；读得准不准请对照标准音自己听</small>` : "");
}

function renderZh() {
  $("zh-body").hidden = !state.zhOpen;
  $("btn-zh").classList.toggle("on", state.zhOpen);
}

function toggleZh() {
  state.zhOpen = !state.zhOpen;
  renderZh();
}

/* Render `text` as individually speakable words.
   keys: stems to highlight; problems: Set of word indices to mark as mispronounced */
function renderWords(el, text, keys, problems, near) {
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
    if (near && near.has(wi)) span.classList.add("near");
    else if (problems && problems.has(wi)) span.classList.add("bad");
    span.title = "点击或停留单独听";
    span.addEventListener("click", () => {
      cancelHover(); cancelAuto(); speak(part, "word");
      loadIpa(part).then((ipa) => { if (ipa) toast(`${part}  ${ipa}`, 3000); });
    });
    span.addEventListener("mouseenter", () => scheduleHover(part, span));
    span.addEventListener("mouseleave", cancelHover);
    el.appendChild(span);
    wi++;
  }
}

function renderSentence(item, problems, near) {
  renderWords($("sentence"), item.example, keyStems(item), problems, near);
}

/* ---------- hover to hear a word ---------- */

const HOVER_DELAY_MS = 450;

function hoverAllowed() {
  if (!state.hoverSpeak || state.recording) return false;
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
    if (hoverAllowed()) { cancelAuto(); speak(word, "word"); }
  }, HOVER_DELAY_MS);
  state.hoverSpan = span;
}

function cancelHover() {
  if (state.hoverTimer) clearTimeout(state.hoverTimer);
  state.hoverTimer = null;
  if (state.hoverSpan) state.hoverSpan.classList.remove("pending");
  state.hoverSpan = null;
}

function prefetchWords() {
  const item = current();
  if (!item || !state.hoverSpeak || !state.tts || state.ttsFailed) return;
  if (state.wordsPrefetched === item.id) return;
  state.wordsPrefetched = item.id;
  const words = [...new Set([...tokens(item.expression), ...tokens(item.example)])];
  warm([item.example, item.expression, ...words]);
}

/* ---------- the automatic loop ---------- */

function setAutoState(text, cls = "") {
  const el = $("auto-state");
  el.textContent = text;
  el.className = "auto-state " + cls;
}

/* Stop whatever automatic step is pending; recordings already running keep going. */
function cancelAuto() {
  state.autoGen++;
  clearTimeout(state.autoTimer);
  state.autoTimer = null;
}

function maybeAuto() {
  if (state.auto && state.view === "practice" && current()) autoRun();
}

async function autoRun() {
  cancelAuto();
  const gen = state.autoGen;
  const item = current();
  if (!item || state.recording) return;
  state.idleReason = null;
  if (recallActive()) {
    const R = state.recall;
    if (R.finished) return;
    if (R.secondPending) { secondTry(); return; }
    // the interviewer's line first, as a question to answer (sound only)
    if (item.interviewer && R.k === 0 && !R.askedPlayed) {
      setAutoState("🔊 面试官", "listen");
      const said = await speak(item.interviewer, "sentence");
      if (gen !== state.autoGen || !state.auto) return;
      R.askedPlayed = said !== "failed";
    }
    // time to read the Chinese before the recording starts: 3, 2, 1 (Enter: start now)
    await Promise.race([loadCardZh(item, R.k), sleep(4000)]);
    const live = () => gen === state.autoGen && state.auto && state.recall === R && !state.recording;
    if (!live()) return;
    const ok = await countdown(RECALL_READ_S, $("recall-count"), live,
      (n) => setAutoState(`看一下意思，${n} 秒后开始录音（回车马上开始）`, "listen"));
    if (!ok) return;
    await startRecording();
    return;
  }
  setAutoState("🔊 先听标准发音", "listen");
  const how = await speak(item.example, item.isWord ? "word" : "sentence");
  if (gen !== state.autoGen || !state.auto) return;
  if (how === "failed") {
    state.idleReason = "nosound";
    setAutoState("标准音没播出来，先不录音。按回车再听一次，或按 R 直接录音", "idle");
    return;
  }
  if (how !== "ended") return;
  await sleep(250);
  if (gen !== state.autoGen || !state.auto) return;
  await startRecording();
}

/* Time to read a prompt before recording: the number counts down from `seconds`
   in `el`; `onTick(n)` each second. Enter skips the rest (state.countdown.skip).
   False when `live()` stops holding (the user moved on), true when it is time. */
const RECALL_READ_S = 3;
async function countdown(seconds, el, live, onTick) {
  const c = { skip: false };
  state.countdown = c;
  el.hidden = false;
  try {
    for (let n = seconds; n > 0 && !c.skip; n--) {
      el.textContent = String(n);
      if (onTick) onTick(n);
      const until = performance.now() + 1000;
      while (performance.now() < until && !c.skip) {
        await sleep(50);
        if (!live()) return false;
      }
    }
    return live();
  } finally {
    // a newer countdown may have taken over the element: leave it alone then
    if (state.countdown === c) { state.countdown = null; el.hidden = true; }
  }
}

function autoLater(fn, ms) {
  const gen = state.autoGen;
  clearTimeout(state.autoTimer);
  state.autoTimer = setTimeout(() => { if (gen === state.autoGen && state.auto) fn(); }, ms);
}

function setAuto(on) {
  state.auto = on;
  store.set("auto", on);
  if (on) { toast("自动模式：听完自动录音，说完自动打分"); maybeAuto(); }
  else if (state.recording) { cancelAuto(); setAutoState("🎙 录音中，按 R 结束", "rec"); }
  else { cancelAuto(); setAutoState("手动模式：空格听，R 录音（按住说，松开就打分），→ 下一句"); }
  renderAutoButton();
}

function renderAutoButton() {
  const b = $("btn-auto");
  b.classList.toggle("on", state.auto);
  b.textContent = state.auto ? "自动 开" : "自动 关";
}

/* Enter: carry on from wherever the loop stopped */
function resume() {
  if (state.countdown) { state.countdown.skip = true; return; }
  if (state.recording) return;
  if (recallActive()) {
    const R = state.recall;
    if (R.finished) go(1);
    else if (R.secondPending) secondTry();
    else if (!R.revealed) autoRun();
    return;
  }
  const r = $("result");
  if (!r.hidden && state.lastPassed) { go(1); return; }
  if (state.auto) autoRun(); else speak(current().example, current().isWord ? "word" : "sentence");
}

/* ---------- recording ---------- */

function setRecordButton(on) {
  const b = $("btn-record");
  b.classList.toggle("on", on);
  b.textContent = on ? "■ 停止" : "● 录音";
}

/* Start order matters: the microphone and speech recognition are opened first,
   and only once recognition is really listening does the start beep sound.
   The beep is the cue to speak, so the first words are never lost to
   recognition still starting up (it takes Chrome up to a second). */
async function startRecording() {
  if (state.recording || state.starting || !current()) return;
  state.starting = true;
  cancelHover();
  stopSpeech();
  hideResult();
  const gen = state.autoGen;
  const item = current();
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch (e) {
    state.starting = false;
    hold.releasedEarly = false;
    toast("拿不到麦克风权限：" + e.message, 4000);
    setAutoState("拿不到麦克风，检查浏览器权限后按回车继续", "idle");
    return;
  }
  const rec = { stream, chunks: [], heard: [], recognition: null, item, gen, noSpeech: false, active: true, recall: recallActive() };
  // what is being said: in recall the card (a short piece), else the sentence
  rec.target = rec.recall ? state.recall.text : item.example;
  // recall with OpenAI: transcribe in pieces while speaking, so the text is ready soon after the end
  if (rec.recall && serverStt()) {
    rec.chunked = true;
    rec.pcm = [];
    rec.pieceTexts = [];
    rec.pieces = 0;
    rec.segmenter = createSegmenter();
  }
  setAutoState("准备中…听到「嘀」再开口", "busy");

  if (state.engine === "browser") {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (SR) {
      const r = new SR();
      r.lang = "en-US";
      r.continuous = true;
      r.interimResults = true;
      rec.interim = "";
      r.onresult = (e) => {
        let interim = "";
        for (let i = e.resultIndex; i < e.results.length; i++) {
          if (e.results[i].isFinal) rec.heard.push(e.results[i][0].transcript);
          else interim += e.results[i][0].transcript + " ";
        }
        rec.interim = interim;
        if (rec.vad) rec.vad.setReachedEnd(reachedEnd(rec.target, heardText(rec)));
      };
      const listening = new Promise((resolve) => { r.onaudiostart = resolve; });
      // Chrome ends recognition on its own after a pause; restart it while
      // still recording so words after the pause are heard too.
      rec.recogDone = new Promise((resolve) => {
        r.onend = () => {
          if (rec.active) { try { r.start(); return; } catch { /* fall through */ } }
          resolve();
        };
      });
      r.onerror = (e) => { if (e.error === "not-allowed" || e.error === "service-not-allowed") rec.recogFailed = true; };
      try { r.start(); rec.recognition = r; } catch { rec.recognition = null; }
      // With OpenAI scoring the recording itself is what counts: start at once.
      // Waiting here (up to 1.5 s) made people speak before recording began.
      if (rec.recognition && !serverStt()) await Promise.race([listening, sleep(1500)]);
    }
  }

  // the user moved on while this was starting
  if (current() !== item || state.view !== "practice") {
    rec.active = false;
    if (rec.recognition) rec.recognition.abort();
    if (rec.azure) rec.azure.cancel();
    stream.getTracks().forEach((tr) => tr.stop());
    state.starting = false;
    hold.releasedEarly = false;
    return;
  }

  // Azure listens while recording: set it up now, so the connection is made during the beep
  if (state.engine === "azure") {
    // recall: nothing to compare with, so Azure assesses unscripted (for reference only)
    rec.azure = openAzureStream(rec.recall ? { example: "", recall: true } : item);
    if (rec.azure) {
      rec.azure.onPartial = (text) => {
        rec.reached = reachedEnd(rec.target, text);
        if (rec.vad) rec.vad.setReachedEnd(rec.reached);
      };
    }
  }

  fx.recStart();            // the cue to speak; ends before the recording starts
  await sleep(160);
  rec.recorder = new MediaRecorder(stream);
  rec.recorder.ondataavailable = (e) => { if (e.data.size) rec.chunks.push(e.data); };
  rec.stopped = new Promise((resolve) => { rec.recorder.onstop = resolve; });
  rec.recorder.start();
  state.recording = rec;
  state.starting = false;
  setRecordButton(true);
  setAutoState(state.holdToTalk ? HOLD_PROMPT : rec.recall ? "🎙 用英文说出上面的意思，不会就按 H 看答案" : state.auto ? recPrompt() : "🎙 录音中，按 R 结束", "rec");
  watchLevel(rec);
  if (hold.releasedEarly) { hold.releasedEarly = false; stopRecording(); }
}

/* Level meter, plus automatic stop after a pause when the automatic mode is on. */
function watchLevel(rec) {
  let ctx;
  try {
    ctx = new (window.AudioContext || window.webkitAudioContext)();
  } catch { return; }
  rec.ctx = ctx;
  const an = ctx.createAnalyser();
  an.fftSize = 1024;
  const source = ctx.createMediaStreamSource(rec.stream);
  source.connect(an);
  if (rec.azure || rec.chunked) {
    // raw samples for Azure and for transcribing in pieces; the processor only runs when
    // connected through to the output, so a silent gain closes the loop
    const proc = ctx.createScriptProcessor(2048, 1, 1);
    const mute = ctx.createGain();
    mute.gain.value = 0;
    const toPcm = rec.chunked ? makeResampler(ctx.sampleRate) : null;
    proc.onaudioprocess = (e) => {
      if (state.recording !== rec) return;
      const f32 = e.inputBuffer.getChannelData(0);
      if (rec.azure) rec.azure.write(f32, ctx.sampleRate);
      if (toPcm) { const pcm = toPcm(f32); if (pcm.length) rec.pcm.push(pcm); }
    };
    source.connect(proc);
    proc.connect(mute);
    mute.connect(ctx.destination);
  }
  const buf = new Float32Array(an.fftSize);
  const vad = createVad(rec.recall
    // from memory, a short piece, maybe in other words: the end of the card's words
    // (when heard) ends it at once; otherwise a 1 s pause, 2 s early in the piece.
    // Waiting before the first word is long: 10 s brings the answer instead.
    ? { expectedMs: expectedSpeakingMs(rec.target, state.modelMs.get(rec.target)), silenceMs: 1000, earlySilenceMs: 2000, noSpeechMs: 30000, maxMs: 45000 }
    : { expectedMs: expectedSpeakingMs(rec.item.example, state.modelMs.get(rec.item.example)) });
  rec.vad = vad;
  if (rec.reached) vad.setReachedEnd(true);
  $("level").hidden = false;
  let shown = "";
  const tick = () => {
    if (state.recording !== rec) { $("level").hidden = true; return; }
    an.getFloatTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    const rms = Math.sqrt(sum / buf.length);
    const now = performance.now();
    const r = vad.step(rms, now);
    if (r.spoke) rec.vadSpoke = true;
    if (rec.recall && !r.spoke && r.elapsed > RECALL_PEEK_MS && state.recall && state.recall.tryNo === 1) { peekAnswer(); return; }
    if (rec.segmenter && rec.segmenter.step(!!r.loud, now) === "cut") sendPiece(rec);
    if (r.loud) { if (!rec.firstVoice) rec.firstVoice = now; rec.lastVoice = now; }
    $("level-bar").style.width = `${Math.min(100, rms * 600)}%`;
    $("level").classList.toggle("voice", !!r.loud);
    if (state.auto && !state.holdToTalk) {
      if (r.action === "nospeech") { rec.noSpeech = true; stopRecording(); return; }
      if (r.action === "stop") { stopRecording(); return; }
      // tell the user a pause is being timed, so carrying on keeps it going
      const msg = r.stopsIn !== null
        ? `停顿中… ${(r.stopsIn / 1000).toFixed(1)} 秒后结束，接着说就不会停`
        : rec.recall ? "🎙 用英文说出上面的意思，不会就按 H 看答案" : recPrompt();
      if (msg !== shown) { setAutoState(msg, "rec"); shown = msg; }
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

async function stopRecording() {
  const rec = state.recording;
  if (!rec) return;
  state.recording = null;
  rec.active = false;
  setRecordButton(false);
  $("level").hidden = true;
  const stoppedAt = performance.now();
  if (rec.azure) rec.azure.close();          // end of audio: Azure finishes the assessment now
  rec.recorder.stop();
  if (rec.recognition) rec.recognition.stop();
  if (rec.vadSpoke && rec.firstVoice) addSpeech(Math.min(60000, rec.lastVoice - rec.firstVoice));
  await rec.stopped;
  rec.stream.getTracks().forEach((t) => t.stop());
  if (rec.ctx) rec.ctx.close().catch(() => {});
  const blob = new Blob(rec.chunks, { type: rec.recorder.mimeType || "audio/webm" });
  setMine(blob);
  // send the recording off for the text that is scored, while the browser's
  // own recogniser finishes in parallel as a fallback
  if (rec.discard) {          // the answer was looked at: nothing to score
    if (rec.recognition) rec.recognition.abort?.();
    if (rec.azure) rec.azure.cancel();
    return;
  }
  if (rec.chunked && !rec.noSpeech) {
    // the last piece, without the pause that ended it (a shorter file comes back sooner)
    const quiet = rec.lastVoice ? Math.max(0, stoppedAt - rec.lastVoice - 300) : 0;
    if (rec.segmenter.speechMs() > 150 || !rec.pieces) sendPiece(rec, quiet);
    rec.textPromise = joinPieceTexts(rec, blob);
  } else if (serverStt() && (state.engine === "browser" || rec.recall) && !rec.noSpeech && blob.size) {
    rec.sttPromise = transcribe(blob, rec.item.example);   // only its technical terms are passed on
  }

  if (rec.noSpeech) {
    if (rec.recognition) rec.recognition.abort?.();
    if (rec.azure) rec.azure.cancel();
    state.idleReason = "silence";
    setAutoState("没听到声音，自动模式先停在这里。准备好了按回车继续", "idle");
    return;
  }
  if (rec.recall) {
    setAutoState("正在听你说了什么…", "busy");
    try { await afterRecall(rec, await scoreRecall(rec), stoppedAt); } catch (e) {
      console.error(e);
      setAutoState("没判断出来，按回车再试", "idle");
    }
    return;
  }
  setAutoState("打分中…", "busy");
  showPending();
  try {
    const result = state.engine === "azure"
      ? await scoreWithAzure(rec, blob, stoppedAt)
      : await assessBrowser(rec);
    if (!result) { setAutoState(""); return; }
    showResult(rec.item, result);
    if (result.noSpeech) {
      // Sound was recorded but the browser gave no text: counts as a try
      // that did not pass (not saved), so the loop moves on instead of
      // asking for the same thing again and again.
      if (rec.vadSpoke) { unrecognised(rec); return; }
      setAutoState("没识别到语音，按回车再来一次", "idle");
      return;
    }
    await afterScore(rec, result, blob);
  } catch (e) {
    console.error(e);
    showError("评分失败：" + (e.message || e));
    setAutoState("评分失败，按回车再试", "idle");
  }
}

/* Azure's score: from the stream that listened while recording, or, when that did
   not work out, from the finished recording. */
async function scoreWithAzure(rec, blob, stoppedAt) {
  const timing = { text: rec.item.example };
  let result = rec.azure ? await finishAzureStream(rec.azure) : null;
  if (result) {
    timing.mode = "stream";
    timing.audioSec = rec.azure.bytes / 32000;
    timing.note = `实时文字 ${rec.azure.partials || 0} 次${rec.reached ? "，听到了句尾" : ""}`;
  } else {
    timing.mode = "batch";
    if (rec.azure) timing.note = rec.azure.bytes ? "流式失败，改为录完再评" : "流式没收到音频，改为录完再评";
    result = await assessAzure(blob, rec.item, timing);
  }
  timing.totalMs = Math.round(performance.now() - stoppedAt);
  logScoreTiming(timing);
  return result;
}

/* ---------- hold to talk ----------
   R and the record button work two ways, with nothing to set: tap to start and
   tap again to stop (or let the pause end it); or hold while speaking and let go
   when done, which scores at once with no pause to wait for. A press is a hold
   once it lasts HOLD_MS. */
const HOLD_MS = 400;
const HOLD_PROMPT = "🎙 按住说，松开就打分";
const hold = { down: false, at: 0, timer: null, startedHere: false, releasedEarly: false };

function pressRecord() {
  if (hold.down) return;
  hold.down = true;
  hold.at = performance.now();
  hold.startedHere = false;
  hold.releasedEarly = false;
  if (state.recording) { stopRecording(); return; }   // a second tap
  if (state.starting) return;
  hold.startedHere = true;
  cancelAuto();
  startRecording();
  hold.timer = setTimeout(() => {
    if (!hold.down || !hold.startedHere) return;
    state.holdToTalk = true;
    if (state.recording) setAutoState(HOLD_PROMPT, "rec");
  }, HOLD_MS);
}

function releaseRecord() {
  if (!hold.down) return;
  hold.down = false;
  clearTimeout(hold.timer);
  const wasHold = hold.startedHere && performance.now() - hold.at >= HOLD_MS;
  hold.startedHere = false;
  state.holdToTalk = false;
  if (!wasHold) return;                 // a tap: recording goes on until the next tap or the pause
  if (state.recording) stopRecording();
  else if (state.starting) hold.releasedEarly = true;   // let go before the beep: stop as soon as it starts
}

function toggleRecording() {
  if (state.recording) { stopRecording(); return; }
  cancelAuto();
  startRecording();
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
  cancelAuto();
  stopSpeech();
  new Audio(state.myAudioUrl).play();
}

/* ---------- after a score: save, celebrate, move on ---------- */

async function afterScore(rec, result, blob) {
  if (rec.item.isWord) return afterWordScore(rec, result, blob);
  const s = state.session;
  const item = rec.item;
  const passed = result.score >= state.passScore;
  state.lastPassed = passed;
  state.visitTries++;

  let saved = null;
  try {
    saved = await api("/api/attempts", {
      method: "POST",
      body: JSON.stringify({
        item_id: item.id, engine: result.engine, score: result.score,
        accuracy: result.accuracy ?? null, fluency: result.fluency ?? null,
        completeness: result.completeness ?? null, prosody: result.prosody ?? null,
        problem_words: result.problemWords, heard: result.heard ?? null,
      }),
    });
  } catch (e) {
    toast("成绩没保存上：" + e.message, 4000);
  }
  uploadRecording(item.id, blob, result.score);

  if (saved) {
    const fresh = { ...item, ...saved.item };
    state.byId.set(fresh.id, fresh);
    const idx = state.items.findIndex((i) => i.id === fresh.id);
    if (idx >= 0) state.items[idx] = fresh;
    if (current() && current().id === fresh.id) renderStage(fresh);
  }

  // session bookkeeping and feedback
  if (s && saved && !result.noSpeech) noteMissedWords(s, item, saved.drill_words || []);
  if (s) {
    s.done.add(item.id);
    if (!s.firstTry.has(item.id)) s.firstTry.set(item.id, passed);
    if (passed) {
      s.passed.add(item.id);
      if (state.visitTries === 1 && s.firstTry.get(item.id)) {
        s.combo++;
        s.bestCombo = Math.max(s.bestCombo, s.combo);
      }
    } else {
      s.combo = 0;
    }
    renderCombo();
  }

  let pause = passed ? 900 : 1000;
  const up = saved && saved.item.stage > saved.stage_before;
  if (up) {
    const big = saved.item.stage >= 2;
    if (s) s.stageUps.push({ id: item.id, stage: saved.item.stage });
    fx.stageUp();
    celebrate(`升级 ${stageLabel(saved.item.stage)}`, big);
    pause = big ? 2200 : 1400;
  } else if (passed) {
    if (s && s.combo >= 2) fx.combo(s.combo);   // the combo chip on the card bumps
    else fx.pass();
  }
  // passed with words marked red: leave time to see which ones
  const redWords = passed && result.problems && result.problems.size > 0;
  if (redWords) pause = Math.max(pause, 2500);
  // achievements are still counted on the server, no longer shown (docs/UNITS.md, section 46)

  if (rec.gen !== state.autoGen && state.auto) {
    // the card changed or the user took over while scoring
    setAutoState(passed ? "达标 ✓ 按 → 下一句" : "按回车再来一次");
    return;
  }
  if (!state.auto) {
    setAutoState(passed ? "达标 ✓ 按 → 下一句" : "再听一遍、再读一次试试（空格听，R 录音）");
    return;
  }
  if (passed) {
    setAutoState(redWords ? "达标 ✓ 红色的词还可以更准，点一下单独听" : "达标 ✓ 马上下一句", "pass");
    autoLater(() => go(1), pause);
  } else if (state.visitTries < SENTENCE_TRIES) {
    setAutoState("再听一遍，再读一次", "again");
    autoLater(autoRun, pause + 300);
  } else {
    requeue(item.id);
    setAutoState("先放过，过几句再回来练", "again");
    autoLater(() => go(1), pause + 400);
  }
}

const WORD_TRIES = 2;       // tries at a word before moving on to the next
const SENTENCE_TRIES = 2;   // tries at a sentence before moving on

/* Recorded but not recognised: a try that did not pass, not saved. */
function unrecognised(rec) {
  const item = rec.item;
  const s = state.session;
  state.visitTries++;
  state.lastPassed = false;
  if (s && !item.isWord) { s.combo = 0; renderCombo(); }
  const max = item.isWord ? WORD_TRIES : SENTENCE_TRIES;
  if (rec.gen !== state.autoGen || !state.auto) {
    setAutoState("浏览器没识别出来，再说一次（R 录音）或按 → 下一个", "idle");
    return;
  }
  if (state.visitTries < max) {
    setAutoState(`浏览器没识别出来，再来一次（第 ${state.visitTries + 1}/${max} 次）`, "again");
    autoLater(autoRun, 1200);
  } else if (item.isWord) {
    wordMovesOn();
  } else {
    const later = s && !s.requeued.has(item.id);
    requeue(item.id);
    setAutoState(later ? `${max} 次没过，先换下一个，这个排到最后再练` : `${max} 次没过，先换下一个`, "again");
    autoLater(() => go(1), 1200);
  }
}

/* One try at a single word: two correct in a row clears it. */
async function afterWordScore(rec, result, blob) {
  const s = state.session;
  const word = norm(rec.item.word);
  const passed = result.score >= state.passScore;
  state.lastPassed = passed;
  state.visitTries++;
  s.done.add(rec.item.id);
  api("/api/word-attempts", {
    method: "POST",
    body: JSON.stringify({ word, score: result.score, cleared: passed, heard: result.heard ?? null }),
  }).catch((e) => toast("没保存上：" + e.message));
  uploadRecording(null, blob, result.score, word);
  if (passed) { s.passed.add(rec.item.id); fx.pass(); celebrate("过 ✓"); }
  if (current() === rec.item) renderReps(rec.item);

  if (rec.gen !== state.autoGen || !state.auto) {
    setAutoState(passed ? "过 ✓ 按 → 下一个" : "再听一遍、再说一次（空格听，R 录音），或按 → 下一个");
    return;
  }
  if (passed) {
    setAutoState("过 ✓ 下一个词", "pass");
    autoLater(() => go(1), 800);
  } else if (state.visitTries < WORD_TRIES) {
    setAutoState(`再听一遍，再说一次（第 ${state.visitTries + 1}/${WORD_TRIES} 次）`, "again");
    autoLater(autoRun, 900);
  } else {
    wordMovesOn();
  }
}

/* A word not passed in its tries: on to the next one. It stays on the
   problem list, so it comes up again next time; no retry at the end. */
function wordMovesOn() {
  setAutoState("这次先到这里，下次再练这个词", "again");
  autoLater(() => go(1), 1000);
}

/* Put a sentence that did not pass at the end of the round, once per session.
   It goes after the planned sentences, so the planned count never changes. */
function requeue(id) {
  const s = state.session;
  if (!s || s.requeued.has(id)) return;
  s.requeued.add(id);
  const orig = s.queue.find((q) => q.id === id) || { id };
  s.queue.push({ ...orig, kind: orig.word ? "drill" : "again" });
  renderRunbar();
}

function uploadRecording(itemId, blob, score, word = null) {
  if (!blob || !blob.size) return;
  const fd = new FormData();
  if (word) fd.append("word", word); else fd.append("item_id", itemId);
  fd.append("score", String(score));
  const type = (blob.type || "audio/webm").split(";")[0];
  const ext = { "audio/mp4": "m4a", "audio/ogg": "ogg" }[type] || "webm";
  fd.append("audio", new File([blob], `rec.${ext}`, { type }));
  fetch("/api/recordings", { method: "POST", body: fd }).catch(() => {});
}

/* ---------- scoring: browser (rough) ---------- */

/* Everything recognition has heard so far: finished phrases plus the one in progress. */
function heardText(rec) {
  return [...rec.heard, rec.interim || ""].join(" ");
}

/* ---------- by sound: near misses ---------- */

async function comparePairs(pairs) {
  if (!pairs.length) return [];
  try {
    return (await api("/api/compare", { method: "POST", body: JSON.stringify({ pairs }) })).results;
  } catch { return pairs.map(() => null); }
}

/* Correct IPA with the sounds to watch marked, as HTML. */
function ipaHtml(segments) {
  return "/" + segments.map((s) => s.bad ? `<b class="off">${escapeHtml(s.text)}</b>` : escapeHtml(s.text)).join("") + "/";
}

/* Words heard as a similar-sounding word: unit index → {w, word, segments, short}. */
async function nearMisses(sentence, m) {
  const cands = nearCandidates(sentence, m);
  const res = await comparePairs(cands.map((c) => [c.word, c.heard]));
  const out = new Map();
  cands.forEach((c, k) => { if (res[k] && res[k].near) out.set(c.unit, { ...c, ...res[k] }); });
  return out;
}

/* A single word not heard as itself: judge it by how close the sound was. */
async function judgeWordBySound(rec, m, engine, text) {
  const word = rec.item.word;
  // each heard word, and the whole of it for words like high-order ("high odor")
  const heardWords = [...new Set(tokens(text))].slice(0, 6);
  const whole = tokens(text).join(" ");
  const tries = heardWords.map((h) => [word, h]);
  if (heardWords.length > 1 && tokens(text).length <= 6) tries.push([word, whole]);
  const res = (await comparePairs(tries)).filter(Boolean);
  const best = res.sort((a, b) => a.distance - b.distance)[0];
  const base = { engine, heard: text, problems: new Set([0]), problemWords: [norm(word)] };
  if (!best) {
    // nothing heard that the dictionary knows: the recogniser can't be trusted here
    return { ...base, score: 0, noSpeech: true, message: "这次没判准（识别出的内容查不到读音），不算。再说一次。" };
  }
  if (best.near && best.short) {
    return { ...base, score: 85, segments: best.segments,
      message: "很接近了。这么短的词识别本身不太准，这次算过。标出来的音可以再留意一下。" };
  }
  if (best.near) {
    return { ...base, score: 60, segments: best.segments, message: "接近了，注意标出来的那个音，再听一遍标准发音。" };
  }
  return { ...base, score: 0, message: "和这个词差得比较多，再听一遍标准发音试试。" };
}

/* Text of a recording from OpenAI; null when that did not work. */
async function transcribe(blob, reference) {
  const fd = new FormData();
  const type = (blob.type || "audio/webm").split(";")[0];
  const ext = { "audio/mp4": "m4a", "audio/ogg": "ogg" }[type] || "webm";
  fd.append("audio", new File([blob], `rec.${ext}`, { type }));
  fd.append("reference", reference);
  try {
    const res = await fetch("/api/transcribe", { method: "POST", body: fd });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || res.status);
    return (await res.json()).text;
  } catch (e) {
    console.warn("transcription failed, using the browser's recogniser", e);
    return null;
  }
}

async function assessBrowser(rec) {
  // OpenAI first (much better with single words and model names); the
  // browser's recogniser when that is not set up or fails
  let text = null, engine = "browser";
  if (rec.sttPromise) {
    text = await Promise.race([rec.sttPromise, sleep(10000).then(() => null)]);
    if (text !== null) engine = "openai";
  }
  if (!text || !text.trim()) {
    if (!rec.recognition && text === null) {
      showError("这个浏览器不支持语音识别，没法打分。请用 Chrome 或 Safari，或者配置 OpenAI / Azure。");
      return null;
    }
    if (rec.recognition) {
      await Promise.race([rec.recogDone, sleep(1500)]);
      // A single short word often gets no result until a second or two after
      // stopping; keep waiting a little longer when nothing has come yet.
      if (!heardText(rec).trim()) await Promise.race([rec.recogDone, sleep(3000)]);
      if (heardText(rec).trim()) { text = heardText(rec); engine = "browser"; }
    }
  }
  rec.heardFinal = text || "";
  const m = matchSentence(rec.item.example, text || "");
  if (!m.heard.length) {
    const spoke = rec.vad && rec.vadSpoke;
    return {
      engine, score: 0, problems: new Set(), problemWords: [], noSpeech: true,
      message: spoke
        ? "录到了声音，但没识别出文字。这次不记成绩，再说一次，可以稍微慢一点、清楚一点。"
        : "没听到声音，再试一次。这次不记成绩。",
    };
  }
  if (rec.item.isWord && m.said.size < m.n) return judgeWordBySound(rec, m, engine, text);
  const near = await nearMisses(rec.item.example, m);
  const score = Math.round(((m.said.size + 0.5 * near.size) / m.n) * 100);
  const problemUnits = new Set([...Array(m.n).keys()].filter((i) => !m.said.has(i)));
  const nearWords = new Map([...near.values()].map((c) => [c.w, c]));
  return {
    engine,
    score,
    heard: text,
    near: nearWords,
    ...mapUnitProblems(rec.item.example, problemUnits),
    message: engine === "openai"
      ? "看每个词有没有说到，语调和音素细节在 v0.3 加入。红色的词点一下可以单独听。"
      : "简易评分（浏览器识别）：只判断每个词有没有被听懂，还不评语调。",
  };
}

function mapUnitProblems(example, problemUnits) {
  const problems = new Set();
  const words = new Set();
  let u = 0;
  tokens(example).forEach((tok, wi) => {
    for (const _ of tokenUnits(tok)) {
      if (problemUnits.has(u)) { problems.add(wi); if (!isTechnical(tok)) words.add(norm(tok)); }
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
    const v = Math.max(-1, Math.min(1, f32[i]));
    i16[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
  }
  return i16;
}

/* Azure's recogniser set up for one sentence or word, reading from `audioConfig`.
   Long pauses inside the sentence must not end it: the early pause the VAD allows
   (4 s) stays inside one segment, and the recording itself ends the audio. */
function azureRecognizer(SDK, token, region, item, audioConfig) {
  const speechConfig = SDK.SpeechConfig.fromAuthorizationToken(token, region);
  speechConfig.speechRecognitionLanguage = "en-US";       // prosody assessment is en-US only
  speechConfig.setProperty(SDK.PropertyId.Speech_SegmentationSilenceTimeoutMs, "4500");
  speechConfig.setProperty(SDK.PropertyId.SpeechServiceConnection_InitialSilenceTimeoutMs, "10000");
  const recognizer = new SDK.SpeechRecognizer(speechConfig, audioConfig);
  // phonemes in IPA, so the sounds to watch can be shown as they are written
  const pa = SDK.PronunciationAssessmentConfig.fromJSON(JSON.stringify(item.recall
    ? { referenceText: "", gradingSystem: "HundredMark", granularity: "Word", enableMiscue: false }   // unscripted
    : {
      referenceText: azureReference(item.example),
      gradingSystem: "HundredMark",
      granularity: "Phoneme",
      phonemeAlphabet: "IPA",
      enableMiscue: !item.isWord,
    }));
  if (!item.isWord) pa.enableProsodyAssessment = true;
  pa.applyTo(recognizer);
  return recognizer;
}

function recognizeOnce(recognizer) {
  return new Promise((resolve, reject) => {
    recognizer.recognizeOnceAsync(
      (r) => { recognizer.close(); resolve(r); },
      (err) => { recognizer.close(); reject(new Error(err)); },
    );
  });
}

/* Float samples at any rate → 16 kHz 16-bit PCM, chunk by chunk (averaging the
   samples each output sample covers, which also filters out what 16 kHz cannot hold). */
function makeResampler(inRate, outRate = 16000) {
  const ratio = inRate / outRate;
  let carry = new Float32Array(0);
  return (chunk) => {
    let input = chunk;
    if (carry.length) {
      input = new Float32Array(carry.length + chunk.length);
      input.set(carry);
      input.set(chunk, carry.length);
    }
    const n = Math.floor(input.length / ratio);
    const out = new Int16Array(n);
    for (let k = 0; k < n; k++) {
      const a = Math.floor(k * ratio), b = Math.max(a + 1, Math.floor((k + 1) * ratio));
      let sum = 0;
      for (let i = a; i < b; i++) sum += input[i];
      const v = Math.max(-1, Math.min(1, sum / (b - a)));
      out[k] = v < 0 ? v * 0x8000 : v * 0x7fff;
    }
    carry = input.slice(Math.floor(n * ratio));
    return out;
  };
}

/* Transcribing in pieces (recall): what was recorded since the last cut goes off now.
   `trimMs`: drop that much from the end (the pause that ended the recording). */
function sendPiece(rec, trimMs = 0) {
  const pcm = rec.pcm.splice(0);
  let drop = Math.floor((trimMs / 1000) * 16000);
  while (drop > 0 && pcm.length) {
    const last = pcm[pcm.length - 1];
    if (last.length <= drop) { drop -= last.length; pcm.pop(); }
    else { pcm[pcm.length - 1] = last.subarray(0, last.length - drop); drop = 0; }
  }
  if (!pcm.length) return;
  const wav = new Blob([pcmToWav(pcm, 16000)], { type: "audio/wav" });
  rec.pieces++;
  rec.pieceTexts.push(transcribe(wav, state.recall ? state.recall.text : rec.item.example));
}

/* The pieces' texts in order; the whole recording when a piece failed. */
async function joinPieceTexts(rec, blob) {
  const texts = await Promise.all(rec.pieceTexts);
  if (texts.every((t) => t !== null)) return texts.map((t) => t.trim()).filter(Boolean).join(" ");
  return blob.size ? transcribe(blob, rec.item.example) : null;
}

/* Azure assessment that listens while the recording runs. Opened before the
   start beep: the connection is made while the user starts speaking, audio is
   sent as it is recorded, and when the recording stops Azure only has the end
   of it left to do. Audio written before the connection is ready waits in the
   push stream. */
function openAzureStream(item) {
  const SDK = window.SpeechSDK;
  if (!SDK) return null;
  const s = { item, bytes: 0, opened: performance.now(), closed: false, resample: null };
  try {
    s.push = SDK.AudioInputStream.createPushStream(SDK.AudioStreamFormat.getWaveFormatPCM(16000, 16, 1));
  } catch { return null; }
  s.result = (async () => {
    const { token, region } = await getToken();
    if (s.cancelled) return null;
    const recognizer = azureRecognizer(SDK, token, region, item, SDK.AudioConfig.fromStreamInput(s.push));
    // what has been heard so far, as the user speaks: tells when the end of the sentence is said
    s.partials = 0;
    recognizer.recognizing = (_, e) => {
      s.partials++;
      if (s.onPartial && e && e.result) s.onPartial(e.result.text || "");
    };
    s.connecting = performance.now();
    return recognizeOnce(recognizer);
  })();
  s.result.catch(() => {});      // looked at in finish(); never an unhandled rejection
  s.write = (f32, rate) => {
    if (s.closed) return;
    if (!s.resample) s.resample = makeResampler(rate);
    const pcm = s.resample(f32);
    if (pcm.length) { s.push.write(pcm.buffer); s.bytes += pcm.byteLength; }
  };
  s.close = () => { if (!s.closed) { s.closed = true; try { s.push.close(); } catch { /* already closed */ } } };
  s.cancel = () => { s.cancelled = true; s.close(); };
  return s;
}

/* The streamed result; null when streaming did not work out (no audio reached it,
   or the connection failed), so the caller scores the recording instead. */
async function finishAzureStream(s) {
  s.close();
  if (!s.bytes) return null;
  try {
    const r = await Promise.race([s.result, sleep(10000).then(() => { throw new Error("no answer in 10 s"); })]);
    return r ? azureOutcome(window.SpeechSDK, r, s.item) : null;
  } catch (e) {
    console.warn("streamed Azure assessment failed; scoring the recording instead:", e.message || e);
    return null;
  }
}

/* Score a finished recording in one go (when streaming was not possible). */
async function assessAzure(blob, item, timing = {}) {
  const SDK = window.SpeechSDK;
  if (!SDK) throw new Error("Azure Speech SDK 没加载上，检查网络");
  let t = performance.now();
  const { token, region } = await getToken();
  const pcm = await toPcm16k(blob);
  timing.convertMs = Math.round(performance.now() - t);

  const format = SDK.AudioStreamFormat.getWaveFormatPCM(16000, 16, 1);
  const push = SDK.AudioInputStream.createPushStream(format);
  push.write(pcm.buffer);
  push.close();
  t = performance.now();
  const result = await recognizeOnce(azureRecognizer(SDK, token, region, item, SDK.AudioConfig.fromStreamInput(push)));
  timing.azureMs = Math.round(performance.now() - t);
  return azureOutcome(SDK, result, item);
}

/* An SDK recognition result → what the page shows. */
function azureOutcome(SDK, result, item) {
  if (item.recall) return azureRecallOutcome(SDK, result);
  if (result.reason !== SDK.ResultReason.RecognizedSpeech) {
    return { engine: "azure", score: 0, problems: new Set(), problemWords: [], noSpeech: true, message: "没识别到语音，再试一次。这次不记成绩。" };
  }
  let detail = null;
  try {
    const json = JSON.parse(result.properties.getProperty(SDK.PropertyId.SpeechServiceResponse_JsonResult));
    detail = (json.NBest || [])[0] || null;
  } catch { /* fall back to the SDK's own view below */ }
  if (!detail) detail = SDK.PronunciationAssessmentResult.fromResult(result).detailResult;

  const a = analyzeAzure(item.example, detail, !!item.isWord);
  const out = {
    engine: "azure",
    score: a.score,
    accuracy: a.accuracy,
    fluency: a.fluency,
    completeness: a.completeness,
    prosody: a.prosody,
    heard: detail && (detail.Lexical || detail.Display) || "",
    focus: a.focus,
    timingLines: item.isWord ? null : describeTiming(a.timing),
    problems: a.problems,
    problemWords: a.problemWords,
    message: a.focus.size ? "红色的词读得不准，下面标出了要注意的音；点词可以单独听。" : "",
  };
  if (item.isWord && a.focus.size) out.segments = a.focus.get(0).segments;
  return out;
}

/* Unscripted (recall): what Azure heard, and its overall scores for reference. */
function azureRecallOutcome(SDK, result) {
  if (result.reason !== SDK.ResultReason.RecognizedSpeech) return { engine: "azure", heard: "", pron: null, fluency: null };
  let d = null;
  try {
    d = (JSON.parse(result.properties.getProperty(SDK.PropertyId.SpeechServiceResponse_JsonResult)).NBest || [])[0] || null;
  } catch { /* text only */ }
  const p = (d && d.PronunciationAssessment) || {};
  const num = (x) => (typeof x === "number" && !Number.isNaN(x) ? Math.round(x) : null);
  return { engine: "azure", heard: (d && (d.Display || d.Lexical)) || result.text || "", pron: num(p.PronScore ?? p.AccuracyScore), fluency: num(p.FluencyScore) };
}

/* How long scoring took, after the recording stopped: in the console and the server log. */
function logScoreTiming(t) {
  const parts = [`${t.mode === "stream" ? "边录边评" : "录完再评"}：停止后 ${(t.totalMs / 1000).toFixed(2)} 秒出分`];
  if (t.convertMs != null) parts.push(`转换 ${t.convertMs} ms`);
  if (t.azureMs != null) parts.push(`Azure ${t.azureMs} ms`);
  if (t.audioSec != null) parts.push(`录音 ${t.audioSec.toFixed(1)} 秒`);
  if (t.note) parts.push(t.note);
  console.info("[score timing]", parts.join("，"));
  reportClient("score_timing", t.text, parts.join("，"));
}

/* ---------- results ---------- */

function band(score) {
  if (score >= state.passScore) return "good";
  if (score >= 70) return "ok";
  return "low";
}

function hideResult() {
  $("result").hidden = true;
  $("result-badge").hidden = true;
  state.lastPassed = false;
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
  // not judged (nothing recognised, or nothing it could be checked against):
  // no score, so no 0 on the screen
  big.textContent = r.noSpeech ? "—" : r.score;
  big.dataset.band = r.noSpeech ? "" : band(r.score);
  big.classList.remove("pop-in"); void big.offsetWidth; big.classList.add("pop-in");
  const subs = [["发音准确", r.accuracy], ["流利度", r.fluency], ["完整度", r.completeness], ["语调节奏", r.prosody]]
    .filter(([, v]) => v !== null && v !== undefined);
  $("subscores").innerHTML = subs.map(([label, v]) =>
    `<div class="sub"><span>${label}</span><div class="bar"><i style="width:${v}%" data-band="${band(v)}"></i></div><b>${v}</b></div>`,
  ).join("");
  $("result-msg").textContent = r.message || "";
  if (r.segments && item.isWord && item === current()) $("drill-ipa").innerHTML = ipaHtml(r.segments);
  if (r.focus && r.focus.size && !item.isWord) {
    const f = document.createElement("span");
    f.className = "near-list";
    f.innerHTML = "要注意的音：" + [...r.focus.values()].slice(0, 4).map((c) =>
      `<span class="near-item">${escapeHtml(c.word)} ${ipaHtml(c.segments)}</span>`).join("　");
    $("result-msg").appendChild(f);
  }
  if (r.timingLines) {
    for (const line of r.timingLines) {
      const l = document.createElement("span");
      l.className = "timing-line";
      l.textContent = line;
      $("result-msg").appendChild(l);
    }
  }
  if (r.near && r.near.size) {
    const n = document.createElement("span");
    n.className = "near-list";
    n.innerHTML = "接近（各算半分），注意标出的音：" + [...r.near.values()].map((c) =>
      `<span class="near-item">${escapeHtml(c.word)} ${ipaHtml(c.segments)}</span>`).join("　");
    $("result-msg").appendChild(n);
  }
  if (state.showHeard && r.heard !== undefined) {
    const h = document.createElement("small");
    h.className = "heard";
    h.textContent = `识别到：${r.heard || "（空）"}`;
    $("result-msg").appendChild(h);
  }
  if (item === current() && !item.isWord) renderSentence(item, r.problems, r.near);
}

/* ---------- finishing a round ---------- */

/* After a round of sentences, its own missed words while they are fresh, then
   a few problem words due for review. */
const TAIL_FRESH = 8;    // at most this many of the round's missed words
const TAIL_REVIEW = 4;   // then this many due problem words not already in

/* Words marked wrong in this round: how often, and which were still wrong in
   the last try at their sentence (those come first). */
function noteMissedWords(s, item, words) {
  if (!s.missCount) { s.missCount = new Map(); s.lastMiss = new Map(); }
  for (const w of words) s.missCount.set(w, (s.missCount.get(w) || 0) + 1);
  s.lastMiss.set(item.id, new Set(words));
}

function roundWords(s) {
  if (!s.missCount) return [];
  const open = new Set();
  for (const set of s.lastMiss.values()) for (const w of set) open.add(w);
  return [...s.missCount.entries()]
    .sort((a, b) => (open.has(b[0]) - open.has(a[0])) || (b[1] - a[1]))
    .map(([w]) => w)
    .slice(0, TAIL_FRESH);
}

async function finishSession(completed) {
  const s = state.session;
  if (!s) return;
  cancelAuto();
  stopSpeech();
  if (state.recording) await stopRecording();
  s.completed = completed;
  // sentence library rounds do not count as the day's practice (docs/UNITS.md, section 43)
  if ((s.mode === "today" || s.mode === "extra" || s.mode === "units") && completed && s.done.size) {
    // a minute on the top problem words, then the summary of both
    if (await startTailDrill(s)) return;
  }
  // the short word drill after a round: show the round's summary with it
  if (s.tail && state.afterDrill) {
    const round = state.afterDrill;
    state.afterDrill = null;
    round.tailWords = { done: s.done.size, passed: s.passed.size, total: s.main, ...(round.tailMix || {}) };
    return showSummary(round, true);
  }
  return showSummary(s, completed);
}

async function startTailDrill(round) {
  const fresh = roundWords(round);
  let review = [];
  try {
    const p = await api("/api/progress");
    review = p.words.due.map((w) => w.word).filter((w) => !fresh.includes(w)).slice(0, TAIL_REVIEW);
  } catch { /* the round's own words only, then */ }
  const words = [...fresh, ...review];
  if (!words.length) return false;
  state.afterDrill = round;
  round.tailMix = { fresh: fresh.length, review: review.length };
  const parts = [fresh.length && `这一组说错的 ${fresh.length} 个`, review.length && `该复习的 ${review.length} 个`].filter(Boolean);
  toast(`顺手练 ${words.length} 个词：${parts.join("，")}`, 3500);
  await sleep(600);
  startSession({ mode: "drill", tail: true, queue: words.map((w) => ({ id: "w:" + w, word: w, kind: "drill" })), pos: 0 });
  return true;
}

async function showSummary(s, completed) {
  let sum = null;
  try { sum = await api("/api/summary"); await loadToday(); } catch (e) { toast(e.message); }
  renderSummary(s, sum);
  // more problem words, for when the drill felt too short: one press, no setting
  const more = $("btn-sum-more");
  more.hidden = true;
  if (s.tailWords || s.mode === "drill") {
    try {
      const p = await api("/api/progress");
      state.dueWords = p.words.due.map((w) => w.word);
      const n = Math.min(DRILL_SIZE, state.dueWords.length);
      if (n) {
        more.textContent = `再练 ${n} 个问题词`;
        more.onclick = () => startDrill();
        more.hidden = false;
      }
    } catch { /* no extra batch then */ }
  }
  switchView("summary");
  if (completed && s.done.size) {
    fx.stageUp();
    if (s.mode === "today" || s.mode === "units") confetti();
  }
}

function renderSummary(s, sum) {
  const nextSec = s.mode === "free"
    ? state.sections.find((x) => x.number > s.section) : null;
  let title = "先练到这里";
  if (s.completed) {
    if (s.mode === "today") title = "这一组练完了 🎉";
    else if (s.mode === "free") title = `第 ${s.section} 节练完了 🎉`;
    else if (s.mode === "list") title = "这几句练完了";
    else if (s.mode === "extra") title = "加练完成 🎉";
    else if (s.mode === "units") title = "这一组练完了 🎉";
    else title = "问题词练完了 🎉";
  }
  $("sum-title").textContent = title;
  const mins = Math.max(1, Math.round((Date.now() - s.started) / 60000));
  const drillNote = s.mode === "drill" && s.done.size
    ? ` 过了 ${s.passed.size} 个，收进"最近过关"；${s.done.size - s.passed.size ? `${s.done.size - s.passed.size} 个过几天再练。` : "全部过了！"}` : "";
  $("sum-sub").textContent = (s.done.size
    ? `这一组用了大约 ${mins} 分钟。` : "这一组还没有录音。") + drillNote +
    (sum && sum.usage && sum.usage.active_s
      ? ` 今天一共练了 ${fmtDuration(sum.usage.active_s)}，开口 ${fmtDuration(sum.usage.speech_s)}。` : "") +
    (s.mode === "today" && sum && sum.stuck
      ? ` 另外有 ${sum.stuck} 句最近总卡，已经放慢出现的频率，可以到进度页单独看看。` : "");

  const streakN = sum ? sum.streak : 0;
  const unit = s.mode === "drill" ? "个" : "句";
  const tw = s.tailWords;
  $("sum-stats").innerHTML = [
    ["练了", `${s.done.size} ${unit}`],
    [s.mode === "drill" ? "过关" : "达标", `${s.passed.size} ${unit}`],
    tw ? ["问题词", `过了 ${tw.passed} / ${tw.total}`] : ["最多连续一次过", `${s.bestCombo} 句`],
    ["连续", `${streakN} 天 🔥`],
  ].map(([k, v]) => `<div class="stat"><span>${k}</span><b>${v}</b></div>`).join("");

  // biggest improvement, with first and latest recording
  const best = s.mode !== "drill" && sum && sum.best;
  const bestEl = $("sum-best");
  if (best) {
    const sameDay = best.first_day === state.today?.day;
    bestEl.hidden = false;
    bestEl.innerHTML = `<h2>进步最大的一句</h2>
      <p class="best-expr">${escapeHtml(best.item.example)}</p>
      <p class="hint">${sameDay ? "今天第一遍" : shortDate(best.first_day)} ${best.first_score} 分 → 今天 ${best.latest_score} 分（+${best.gain}）</p>
      <div class="best-play">
        <button class="btn" data-rec="${best.item.id}/first">▶ ${sameDay ? "第一遍" : "第一次"}</button>
        <button class="btn" data-rec="${best.item.id}/latest">▶ 今天</button>
        <button class="btn" data-model="${best.item.id}">▶ 标准</button>
      </div>`;
  } else bestEl.hidden = true;

  const ups = $("sum-ups");
  if (s.stageUps.length) {
    ups.hidden = false;
    ups.innerHTML = `<h2>升级了 ${s.stageUps.length} 句</h2><ul class="ups">${s.stageUps.map((u) => {
      const it = state.byId.get(u.id);
      return `<li><span class="stage-mini" data-stage="${u.stage}">${stageLabel(u.stage)}</span>${escapeHtml(it ? it.expression : u.id)}</li>`;
    }).join("")}</ul>`;
  } else ups.hidden = true;

  $("sum-badges").hidden = true;

  const primary = $("btn-sum-primary");
  if (s.mode === "drill") {
    primary.textContent = "回到进度";
    primary.onclick = () => switchView("progress");
  } else if (s.mode === "free" && s.completed && nextSec) {
    primary.textContent = `继续第 ${nextSec.number} 节`;
    primary.onclick = () => startFree(nextSec.number);
  } else if (s.mode === "units") {
    primary.textContent = s.completed ? "再来一组回忆" : "接着练";
    primary.onclick = startUnits;
  } else if (s.mode === "today" && !s.completed) {
    primary.textContent = "接着练";
    primary.onclick = async () => { await loadToday(); startToday(); };
  } else if (state.today && state.today.queue.length) {
    // short rounds: the next one is ready
    primary.textContent = `再来一组（${state.today.queue.length} 句）`;
    primary.onclick = startToday;
  } else if (state.today && state.today.new_left) {
    primary.textContent = `再来一组（+${state.today.new_per_day} 新句）`;
    primary.onclick = moreRound;
  } else if (state.today && state.today.extra_round && state.today.extra_round.queue.length) {
    primary.textContent = `加练一组（${state.today.extra_round.queue.length} 句）`;
    primary.onclick = startExtra;
  } else {
    primary.textContent = "回句子库";
    primary.onclick = () => switchView("library");
  }
}


/* ---------- progress view ---------- */

/* ---------- progress: how the questions are going (docs/UNITS.md, section 46) ---------- */

const KIND_ORDER = ["behavioural", "design", "card"];

/* The CEFR estimate in detail (docs/UNITS.md, section 59): the four dimensions and the
   recent answers it comes from. */
function renderLevelCard(L) {
  const el = $("prog-level");
  if (!L) { el.hidden = true; return; }
  el.hidden = false;
  const chart = L.history.length ? scoreChart(L) : "";
  if (!L.ready) {
    el.innerHTML = `<p class="card-kicker">Speaking level (CEFR estimate)</p><h3>Still estimating</h3>
      <p class="card-text">${Math.max(0, L.needed - L.answers)} more practice round${L.needed - L.answers === 1 ? "" : "s"} (a quick-question group, a full answer or a baseline-test answer) and your estimate appears here: four scores from 0 to 100 on CEFR descriptors, and where you stand against the C1 target (${L.target_score}).</p>
      <div class="part-pills">${levelPills(L)}</div>${unscoredHtml(L)}${chart}`;
    return;
  }
  const dims = Object.entries(L.dimensions).map(([k, v]) => `<div class="dim">
      <div class="jbar-head"><span>${escapeHtml(L.dimension_names[k] || k)}</span><b>${v} · ${bandOf(L, v)}</b></div>
      <div class="jbar-track"><i style="width:${v}%"></i><i class="bar-marker" style="left:${L.target_score}%"></i></div></div>`).join("");
  const parts = levelPills(L);
  const since = L.start_score ? ` · started at ${L.start_score} (${L.score >= L.start_score ? "+" : ""}${L.score - L.start_score})` : "";
  el.innerHTML = `<p class="card-kicker">Speaking level (CEFR estimate)</p>
    <h3>Level ${L.level} <small>${escapeHtml(L.level_name)} · score ${L.score}${L.to_target ? ` · ${L.to_target} to C1` : " · C1 ✓"}${since}</small></h3>
    <div class="part-pills">${parts}</div>
    ${unscoredHtml(L)}
    ${chart}
    <div class="dims">${dims}</div>
    <p class="jnote">Average of your last ${L.based_on} practice rounds: each full answer (first try, no hint), each quick-question group (its answers averaged) and each baseline-test answer counts once, rated by the AI judge against CEFR spoken-production descriptors. Redos, repairs and recall are left out: they come right after seeing the answer. An estimate, not a certificate. Pronunciation is shown on its own (Azure read-aloud scores).</p>`;
}

function levelPills(L) {
  const partName = { quick: "Quick questions", full: "Full answers", test: "Baseline test" };
  const out = Object.entries(L.parts || {}).map(([k, p]) =>
    `<span class="part-pill">${partName[k]} <b>${p.score} · ${p.level}</b> <small>last ${p.results}</small></span>`);
  const P = L.pronunciation;
  if (P) {
    out.push(`<span class="part-pill pron" title="Azure pronunciation assessment of read-aloud sentences: accuracy ${P.accuracy}, fluency ${P.fluency}, prosody ${P.prosody}. Shown on its own: there is no official way to turn these into a CEFR level.">` +
      `Pronunciation <b>${P.score}</b> <small>Azure, last ${P.readings} readings · not in the CEFR score</small></span>`);
  }
  return out.join("");
}

function unscoredHtml(L) {
  if (!L.unscored) return "";
  return `<div class="unscored" id="unscored"><span>${L.unscored} earlier answer${L.unscored === 1 ? "" : "s"} with a transcript ${L.unscored === 1 ? "has" : "have"} no score yet. Scoring them uses the same rubric; your retest schedule is not touched.</span>
    <button class="btn small" id="btn-score-earlier">Score them</button></div>`;
}

/* Score earlier answers one at a time (each is one call to the judge), then redraw. */
async function scoreEarlier() {
  const box = $("unscored");
  if (!box || box.dataset.busy) return;
  box.dataset.busy = "1";
  let todo;
  try { todo = await api("/api/level/unscored"); } catch (e) { toast(e.message); delete box.dataset.busy; return; }
  if (!todo.judge) { toast("No judging model is configured", 3000); delete box.dataset.busy; return; }
  let done = 0, failed = 0;
  for (const it of todo.items) {
    box.querySelector("span").textContent = `Scoring ${done + failed + 1} of ${todo.items.length}…`;
    try {
      await api("/api/level/score", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(it) });
      done++;
    } catch { failed++; }
  }
  toast(`Scored ${done}${failed ? `, ${failed} failed (try again later)` : ""}`, 3000);
  renderProgress().catch((e) => toast(e.message));
}

/* Every result as a dot over time, with the B2 / C1 / C2 lines: is the score going up? */
function scoreChart(L) {
  const h = L.history, W = 640, H = 170, pad = { l: 34, r: 12, t: 10, b: 22 };
  const lowest = Math.min(...h.map((r) => r.score));
  const lo = Math.max(0, Math.min(55, Math.floor((lowest - 8) / 5) * 5)), hi = 100;
  const x = (i) => pad.l + (h.length === 1 ? (W - pad.l - pad.r) / 2 : i * (W - pad.l - pad.r) / (h.length - 1));
  const y = (v) => pad.t + (hi - Math.max(lo, Math.min(hi, v))) * (H - pad.t - pad.b) / (hi - lo);
  const lines = [["B1", 40], ["B2", 60], ["C1", 75], ["C2", 90]].filter(([, v]) => v >= lo).map(([n, v]) =>
    `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(v)}" y2="${y(v)}" class="${n === "C1" ? "target" : "band"}"/>` +
    `<text x="${pad.l - 6}" y="${y(v) + 4}" text-anchor="end">${n}</text>`).join("");
  // a running mean of the last five, the same as the estimate, so single rounds don't swing the line
  const avg = h.map((_, i) => { const w = h.slice(Math.max(0, i - 4), i + 1); return w.reduce((a, r) => a + r.score, 0) / w.length; });
  const path = avg.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const dots = h.map((r, i) => `<circle cx="${x(i).toFixed(1)}" cy="${y(r.score).toFixed(1)}" r="4" class="${r.kind}">` +
    `<title>${escapeHtml(r.day || "")} · ${{ quick: "quick questions", full: "full answer", test: "baseline test" }[r.kind]} · ${r.score} (${r.level})</title></circle>`).join("");
  return `<figure class="score-chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Score over your practice rounds">
      ${lines}${h.length > 1 ? `<path d="${path}" class="trend"/>` : ""}${dots}</svg>
    <figcaption><span class="key-dot quick"></span>quick-question group <span class="key-dot full"></span>full answer
      ${h.some((r) => r.kind === "test") ? `<span class="key-dot test"></span>baseline test` : ""}
      <span class="key-line"></span>average of the last five</figcaption></figure>`;
}

function bandOf(L, v) {
  const b = L.bands.find((x) => v >= x.from);
  return b ? b.level : "";
}

async function renderProgress() {
  await flushActivity();
  renderAssessEntry();
  api("/api/home").then((h) => renderLevelCard(h.level)).catch(() => renderLevelCard(null));
  const p = await api("/api/answer-progress");
  renderStreak(p.streak);
  const learned = Object.values(p.answer).reduce((x, k) => x + k.learned, 0);
  const due = Object.values(p.answer).reduce((x, k) => x + k.due, 0);
  $("stats").innerHTML = [
    ["连续", `${p.streak} 天`],
    ["今天练了", fmtDuration(p.usage.active_s), `开口 ${fmtDuration(p.usage.speech_s)}`],
    ["完整回答学会", `${learned} 道`],
    ["待复测", `${due} 道`],
  ].map(([k, v, note]) => `<div class="stat"><span>${k}</span><b>${v}</b>${note ? `<small>${note}</small>` : ""}</div>`).join("");
  const q = p.quick;
  $("prog-quick").textContent = q.total
    ? `学会 ${q.learned} 组 · 练过 ${q.started} 组 · 共 ${q.total} 组（一组 4 题）`
    : "还没有快问快答的题。";
  const kinds = KIND_ORDER.filter((k) => p.answer[k]).concat(Object.keys(p.answer).filter((k) => !KIND_ORDER.includes(k)));
  $("prog-answer").innerHTML = kinds.length
    ? `<tr><th></th><th>学会</th><th>练过</th><th>待复测</th><th>共</th></tr>` + kinds.map((k) => {
      const x = p.answer[k];
      return `<tr><td>${ANSWER_KINDS[k] || k}</td><td>${x.learned}</td><td>${x.started}</td><td>${x.due}</td><td>${x.total}</td></tr>`;
    }).join("")
    : `<tr><td>还没有题。</td></tr>`;
  $("prog-retests-block").hidden = !p.retests.length;
  $("prog-retests").innerHTML = p.retests.map((r) =>
    `<li><span>${shortDate(r.day)}</span> ${ANSWER_KINDS[r.kind] || ""} ${escapeHtml(r.ref)}：上次标的 ${r.of} 处，这次说对 ${r.fixed} 处${r.fixed === r.of && r.content_ok ? " ✓" : ""}</li>`).join("");
  api("/api/trend").then((r) => { state.trend = r.days; renderUsageChart(r.days); }).catch(() => {});
}

/* ---------- the sentence library page ---------- */

async function renderLibrary() {
  await flushActivity();
  const [p] = await Promise.all([api("/api/progress"), loadToday()]);
  const t = p.totals;
  const today = state.today;
  const c = today.counts || {};
  const due = [];
  if (c.review) due.push(`复习 ${c.review} 句`);
  if (c.new) due.push(`新句 ${c.new}`);
  if (c.weak) due.push(`回炉 ${c.weak}`);
  $("lib-shadow-text").textContent = today.queue.length
    ? `听标准发音，跟着读，马上打分。下一组：${due.join(" · ")}。`
    : "听标准发音，跟着读，马上打分。现在没有到期的句子，可以加练一组。";
  api("/api/recall-next").then((r) => {
    state.recallNext = r;
    const rc = r.counts || {};
    const parts = [];
    if (rc.review) parts.push(`到期 ${rc.review} 张`);
    if (rc.interaction) parts.push(`互动表达 ${rc.interaction} 句`);
    if (rc.unit) parts.push(`单元 ${rc.unit} 张`);
    $("lib-recall-text").textContent = "看中文说英文，按意思判断。" + (parts.length ? `下一组：${parts.join(" · ")}。` : "现在没有要回忆的句子。");
  }).catch(() => {});
  $("lib-stats").innerHTML = [
    ["★★ 说顺", `${t.stages[2] + t.stages[3] + t.stages[4]} / ${t.total}`],
    ["★ 会读", `${t.stages[1]}`],
    ["今天录音", `${p.today} 次`],
  ].map(([k, v, note]) => `<div class="stat"><span>${k}</span><b>${v}</b>${note ? `<small>${note}</small>` : ""}</div>`).join("");

  renderLegend($("legend2"));
  renderMap($("progress-map"));
  api("/api/trend").then((r) => { state.trend = r.days; renderTrend(r.days); }).catch(() => {});

  $("section-bars").innerHTML = p.sections.map((s) => {
    const smooth = s.stages[2] + s.stages[3] + s.stages[4];
    const read = smooth + s.stages[1];
    const pct = (n) => (s.total ? (n / s.total) * 100 : 0);
    return `<button class="secrow" data-section="${s.number}">
      <span class="sectitle">${s.number}. ${escapeHtml(s.title.split(" — ")[0])}</span>
      <div class="bar wide"><i class="read" style="width:${pct(read)}%"></i><i class="smooth" style="width:${pct(smooth)}%"></i></div>
      <span class="secnum">${smooth} / ${s.total}</span>
    </button>`;
  }).join("");

  state.stuck = p.stuck;
  $("stuck-block").hidden = !p.stuck.length;
  $("stuck").innerHTML = p.stuck.map((x) => `<button class="stuck-row" data-id="${x.id}">
      <span class="stuck-text">${escapeHtml(x.example)}</span>
      <small>没过 ${x.fail_days} 天 · 最好 ${x.best} 分 · 下次 ${shortDate(x.next_day)}</small>
    </button>`).join("");
  renderWordStates(p.words);
}

function renderWordStates(w) {
  state.dueWords = w.due.map((x) => x.word);
  const chip = (x, extra = "") =>
    `<button class="word" data-word="${escapeHtml(x.word)}">${escapeHtml(x.word)} <small>${extra}</small></button>`;
  const btn = $("btn-drill-all");
  btn.hidden = !w.due.length;
  btn.textContent = `练 ${Math.min(DRILL_SIZE, w.due.length)} 个（待练 ${w.due.length} 个）`;
  $("problem-words").innerHTML = w.due.length
    ? w.due.map((x) => chip(x, x.count)).join("")
    : `<p class="hint">${w.resting.length ? "今天该练的都练过了 ✓" : "现在没有问题词。"}</p>`;
  $("resting-block").hidden = !w.resting.length;
  $("resting-words").innerHTML = w.resting.map((x) => chip(x, shortDate(x.next_day))).join("");
  $("cleared-block").hidden = !w.cleared.length;
  $("cleared-summary").textContent = `最近过关 ${w.cleared.length} 个 ✓`;
  $("cleared-words").innerHTML = w.cleared.map((x) =>
    `<span class="word done">${escapeHtml(x.word)} <small>${shortDate(x.day)}</small></span>`).join("");
}

/* ---------- 30-day trend (two small charts, one measure each) ---------- */

const CH = { w: 600, h: 170, l: 40, r: 70, t: 14, b: 30 };

function chartFrame(days, yMax, ticks, w = CH.w) {
  const iw = w - CH.l - CH.r, ih = CH.h - CH.t - CH.b;
  const x = (i) => CH.l + (iw * (i + 0.5)) / days.length;
  const y = (v) => CH.t + ih - (ih * v) / (yMax || 1);
  const grid = ticks.map((v) => `<line class="grid" x1="${CH.l}" x2="${w - CH.r}" y1="${y(v)}" y2="${y(v)}"/>` +
    `<text class="tick" x="${CH.l - 8}" y="${y(v) + 5}" text-anchor="end">${v}</text>`).join("");
  const label = (i, anchor) => `<text class="tick" x="${x(i)}" y="${CH.h - 6}" text-anchor="${anchor}">${shortDate(days[i].day)}</text>`;
  const xLabels = label(0, "start") + label(Math.floor(days.length / 2), "middle") + label(days.length - 1, "end");
  return { x, y, iw, ih, grid, xLabels, step: iw / days.length, w };
}

function niceMax(v) {
  if (v <= 5) return 5;
  const p = Math.pow(10, Math.floor(Math.log10(v)));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
  return 10 * p;
}

function renderTrend(days) {
  // cumulative sentences said smoothly: one line
  const sMax = niceMax(Math.max(1, ...days.map((d) => d.smooth)));
  const f = chartFrame(days, sMax, sMax % 2 ? [0, sMax] : [0, sMax / 2, sMax]);
  const pts = days.map((d, i) => `${f.x(i)},${f.y(d.smooth)}`).join(" ");
  const last = days[days.length - 1];
  $("chart-smooth").innerHTML = `<svg viewBox="0 0 ${CH.w} ${CH.h}" role="img" aria-label="说顺的句子累计，最近 30 天，现在 ${last.smooth} 句">
    ${f.grid}${f.xLabels}
    <polyline class="line" points="${pts}"/>
    <line class="cross" id="cross-smooth" y1="${CH.t}" y2="${CH.h - CH.b}" visibility="hidden"/>
    <circle class="dot" cx="${f.x(days.length - 1)}" cy="${f.y(last.smooth)}" r="4"/>
    <text class="end" x="${f.x(days.length - 1) + 10}" y="${f.y(last.smooth) + 6}">${last.smooth}</text>
    ${hitAreas(days, f, "smooth")}
  </svg>`;

  // daily average score: bars on practice days, a dashed line at the pass mark
  const g = chartFrame(days, 100, [0, 50, 100]);
  const w = Math.max(2, g.step - 2), r = Math.min(4, w / 2), base = g.y(0);
  const bars = days.map((d, i) => {
    if (d.avg === null) return "";
    const x0 = g.x(i) - w / 2, top = g.y(d.avg);
    return `<path class="bar" d="${barPath(x0, w, top, base)}"/>`;
  }).join("");
  const pass = g.y(state.passScore);
  $("chart-avg").innerHTML = `<svg viewBox="0 0 ${CH.w} ${CH.h}" role="img" aria-label="最近 30 天每天的平均分">
    ${g.grid}${g.xLabels}${bars}
    <line class="pass" x1="${CH.l}" x2="${CH.w - CH.r}" y1="${pass}" y2="${pass}"/>
    <text class="tick" x="${CH.w - CH.r + 6}" y="${pass + 5}">达标 ${state.passScore}</text>
    ${hitAreas(days, g, "avg")}
  </svg>`;

  renderUsageChart(days);

  const min = (sec) => (sec ? (sec / 60).toFixed(1) : "0");
  $("trend-table").innerHTML = `<tr><th>日期</th><th>说顺（累计）</th><th>录音次数</th><th>平均分</th><th>练习（分钟）</th><th>开口（分钟）</th></tr>` +
    days.filter((d) => d.attempts || d.active_s).reverse().map((d) =>
      `<tr><td>${shortDate(d.day)}</td><td>${d.smooth}</td><td>${d.attempts}</td><td>${d.avg ?? "—"}</td>` +
      `<td>${min(d.active_s)}</td><td>${min(d.speech_s)}</td></tr>`).join("");
}

/* A bar from the baseline with a rounded top. */
function barPath(x0, w, top, base) {
  const r = Math.min(4, w / 2, Math.max(0, base - top));
  return `M${x0},${base} V${top + r} Q${x0},${top} ${x0 + r},${top} H${x0 + w - r} Q${x0 + w},${top} ${x0 + w},${top + r} V${base} Z`;
}

/* Minutes in use a day, and inside each bar the minutes spent speaking. */
function renderUsageChart(days) {
  const mins = days.map((d) => d.active_s / 60);
  const yMax = niceMax(Math.max(5, ...mins));
  const f = chartFrame(days, yMax, [0, yMax / 2, yMax], CH.w * 2);
  const w = Math.max(2, f.step - 2), base = f.y(0);
  const bars = days.map((d, i) => {
    if (!d.active_s) return "";
    const x0 = f.x(i) - w / 2;
    const speech = Math.min(d.speech_s, d.active_s) / 60;
    return `<path class="bar use" d="${barPath(x0, w, f.y(d.active_s / 60), base)}"/>` +
      (speech > 0 ? `<path class="bar speak" d="${barPath(x0, w, f.y(speech), base)}"/>` : "");
  }).join("");
  const today = days[days.length - 1];
  $("chart-usage").innerHTML = `<svg viewBox="0 0 ${f.w} ${CH.h}" role="img" aria-label="最近 30 天每天练习的分钟数，今天 ${Math.round(today.active_s / 60)} 分钟">
    ${f.grid}${f.xLabels}${bars}
    ${hitAreas(days, f, "usage")}
  </svg>`;
}

/* Invisible full-height columns, one a day, that drive the tooltip. */
function hitAreas(days, f, kind) {
  return days.map((d, i) => `<rect class="hit" data-kind="${kind}" data-i="${i}" x="${f.x(i) - f.step / 2}" y="${CH.t}" width="${f.step}" height="${CH.h - CH.t - CH.b}"/>`).join("");
}

function wireTrendHover() {
  const tip = document.createElement("div");
  tip.className = "chart-tip";
  tip.hidden = true;
  document.body.appendChild(tip);
  for (const id of ["chart-smooth", "chart-avg", "chart-usage"]) {
    const box = $(id);
    box.addEventListener("mousemove", (e) => {
      const h = e.target.closest(".hit");
      if (!h || !state.trend) { tip.hidden = true; return; }
      const d = state.trend[Number(h.dataset.i)];
      tip.textContent = h.dataset.kind === "smooth"
        ? `${shortDate(d.day)} · 说顺 ${d.smooth} 句`
        : h.dataset.kind === "usage"
        ? (d.active_s ? `${shortDate(d.day)} · 练了 ${fmtDuration(d.active_s)} · 开口 ${fmtDuration(d.speech_s)}` : `${shortDate(d.day)} · 没练`)
        : d.attempts ? `${shortDate(d.day)} · 平均 ${d.avg} 分 · 录了 ${d.attempts} 次` : `${shortDate(d.day)} · 没练`;
      tip.hidden = false;
      tip.style.left = `${e.clientX + 12}px`;
      tip.style.top = `${e.clientY - 34}px`;
      const cross = box.querySelector(".cross");
      if (cross) {
        const cx = Number(h.getAttribute("x")) + Number(h.getAttribute("width")) / 2;
        cross.setAttribute("x1", cx); cross.setAttribute("x2", cx); cross.setAttribute("visibility", "visible");
      }
    });
    box.addEventListener("mouseleave", () => {
      tip.hidden = true;
      const cross = box.querySelector(".cross");
      if (cross) cross.setAttribute("visibility", "hidden");
    });
  }
}

/* ---------- views & wiring ---------- */

/* ---------- staying up to date ----------
   A page left open keeps running the code it was opened with. It asks the
   server for the current version every few minutes and whenever it comes back
   into view; when there is a newer one it reloads itself, but only on the home
   page, where that loses nothing (a round is settled before the home page
   shows). Anywhere else (practice, a summary, progress, self-check results)
   it waits until the home page is next shown. */
const PAGE_VERSION = (document.querySelector('meta[name="app-version"]') || {}).content || "";
let newVersionWaiting = false;

async function checkVersion() {
  if (!PAGE_VERSION) return;
  if (!newVersionWaiting) {
    try {
      const r = await fetch("/api/version", { cache: "no-store" });
      if (!r.ok) return;
      const { version } = await r.json();
      if (!version || version === PAGE_VERSION) return;
      newVersionWaiting = true;
    } catch { return; }
  }
  reloadIfSafe();
}

function reloadIfSafe() {
  if (!newVersionWaiting) return;
  if (state.view !== "home" || state.recording || state.starting) return;
  location.reload();
}

function switchView(name) {
  state.view = name;
  const fromLibrary = ["practice", "summary"].includes(name) && state.session && state.session.mode !== "daily";
  for (const t of document.querySelectorAll(".tab"))
    t.classList.toggle("active", t.dataset.view === name || (name === "assess" && t.dataset.view === "progress") ||
      (fromLibrary && t.dataset.view === "library") ||
      (!fromLibrary && !["progress", "check", "assess", "library", "practice-bank", "path", "listen"].includes(name) && t.dataset.view === "home"));
  const crumb = { home: "Today", path: "Learning Path", "practice-bank": "Practice", progress: "My Progress", assess: "My Progress",
    library: "Sentence library", check: "Self-check", answer: "Practice session", talk: "Practice session", practice: "Sentence practice", summary: "Summary",
    listen: "Listen & Repeat" };
  $("crumb-here").textContent = crumb[name] || "";
  document.body.classList.toggle("in-session", ["answer", "talk", "practice", "listen"].includes(name));
  for (const v of ["home", "path", "practice-bank", "practice", "summary", "progress", "library", "check", "assess", "talk", "answer", "listen"]) $("view-" + v).hidden = v !== name;
  if (name !== "assess" && typeof cancelAssessAnswer === "function") cancelAssessAnswer();
  if (name !== "talk" && typeof cancelTalk === "function") cancelTalk();
  if (name !== "answer" && typeof cancelAnswer === "function") cancelAnswer();
  if (name !== "listen" && typeof cancelListen === "function") cancelListen();
  if (name === "listen" && typeof openListen === "function") openListen();
  if (name !== "practice") { cancelAuto(); stopSpeech(); }
  if (name === "progress") renderProgress().catch((e) => toast(e.message));
  if (name === "practice-bank" && typeof loadPracticeBank === "function") loadPracticeBank().catch((e) => toast(e.message));
  if (name === "library") renderLibrary().catch((e) => toast(e.message));
  if (name === "home") { renderHome(); loadToday().catch(() => {}); }
  if (name === "path") renderPath();
  reloadIfSafe();
}

async function leavePractice() {
  if (state.recording) await stopRecording();
  if (state.session && (state.session.done.size || state.session.tail)) await finishSession(false);
  else switchView("home");
}

function playRecording(path) {
  stopSpeech();
  new Audio(`/api/recordings/${path}`).play().catch(() => toast("这段录音没找到"));
}

function wire() {
  for (const t of document.querySelectorAll(".tab")) t.addEventListener("click", () => {
    if (state.view === "practice" && state.session && state.session.done.size) {
      leavePractice().then(() => { if (t.dataset.view !== "home") switchView(t.dataset.view); });
      return;
    }
    switchView(t.dataset.view);
  });
  $("btn-continue").addEventListener("click", () => startDaily("both"));
  $("home-rec").addEventListener("click", (e) => {
    if (e.target.closest("#btn-rec-start")) startDaily("answer");
    else if (e.target.closest("#btn-rec-quick")) startDaily("quick");
  });
  $("btn-path-all").addEventListener("click", () => switchView("path"));
  $("prog-level").addEventListener("click", (e) => { if (e.target.closest("#btn-score-earlier")) scoreEarlier(); });
  for (const id of ["home-topics", "path-topics"]) {
    $(id).addEventListener("click", (e) => {
      const b = e.target.closest(".topic-card");
      if (b && !b.disabled) openTopic(b.dataset.topic);
    });
  }
  $("btn-lib-shadow").addEventListener("click", startShadow);
  $("btn-lib-recall").addEventListener("click", startUnits);
  for (const id of ["progress-map"]) {
    $(id).addEventListener("click", (e) => {
      const b = e.target.closest(".tile");
      if (!b) return;
      const item = state.byId.get(b.dataset.id);
      if (item) startFree(item.section, item.id);
    });
  }
  $("section-bars").addEventListener("click", (e) => {
    const b = e.target.closest(".secrow"); if (b) startFree(Number(b.dataset.section));
  });
  for (const id of ["problem-words", "resting-words"]) {
    $(id).addEventListener("click", (e) => {
      const b = e.target.closest("button.word"); if (b) startDrill(b.dataset.word);
    });
  }
  $("btn-drill-all").addEventListener("click", () => startDrill((state.dueWords || [])[0]));
  $("stuck").addEventListener("click", (e) => {
    const b = e.target.closest(".stuck-row");
    if (b) startList((state.stuck || []).map((x) => x.id), b.dataset.id, "总卡的句子");
  });
  $("btn-drill-say").addEventListener("click", () => { const it = current(); if (it && it.isWord) { cancelAuto(); speak(it.word, "word"); } });
  $("contexts").addEventListener("click", (e) => {
    const c = e.target.closest(".context");
    const it = c && state.byId.get(c.dataset.id);
    if (it) { cancelAuto(); speak(it.example); }
  });
  $("sum-best").addEventListener("click", (e) => {
    const say = e.target.closest("[data-say]"); if (say) { speak(say.dataset.say, "sentence"); return; }
    const r = e.target.closest("[data-rec]"); if (r) playRecording(r.dataset.rec);
    const m = e.target.closest("[data-model]");
    if (m) { const it = state.byId.get(m.dataset.model); if (it) speak(it.example); }
  });
  $("btn-sum-home").addEventListener("click", () => switchView("home"));
  wireTrendHover();

  $("btn-auto").addEventListener("click", () => setAuto(!state.auto));
  $("btn-hint").addEventListener("click", peekAnswer);
  $("btn-asked").addEventListener("click", () => { const it = current(); if (it && it.interviewer) { cancelAuto(); speak(it.interviewer, "sentence"); } });
  $("btn-exit").addEventListener("click", leavePractice);
  $("btn-zh").addEventListener("click", toggleZh);
  $("btn-play").addEventListener("click", togglePlay);
  $("btn-stop").addEventListener("click", () => { cancelAuto(); stopSpeech(); });
  $("sentence").addEventListener("mouseenter", prefetchWords);
  $("hover-speak").checked = state.hoverSpeak;
  $("hover-speak").addEventListener("change", (e) => {
    state.hoverSpeak = e.target.checked;
    store.set("hoverSpeak", state.hoverSpeak);
    cancelHover();
  });
  $("show-heard").checked = state.showHeard;
  $("show-heard").addEventListener("change", (e) => {
    state.showHeard = e.target.checked;
    store.set("showHeard", state.showHeard);
  });
  $("sound-fx").checked = state.soundFx;
  $("sound-fx").addEventListener("change", (e) => {
    state.soundFx = e.target.checked;
    store.set("soundFx", state.soundFx);
  });
  $("btn-slow").addEventListener("click", () => {
    state.slow = !state.slow;
    $("btn-slow").classList.toggle("on", state.slow);
  });
  const recBtn = $("btn-record");
  recBtn.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    try { recBtn.setPointerCapture(e.pointerId); } catch { /* not supported */ }
    pressRecord();
  });
  recBtn.addEventListener("pointerup", releaseRecord);
  recBtn.addEventListener("pointercancel", releaseRecord);
  // keyboard activation of the focused button (no pointer involved)
  recBtn.addEventListener("click", (e) => { if (e.detail === 0) toggleRecording(); });
  document.addEventListener("keyup", (e) => { if (e.key.toLowerCase() === "r") releaseRecord(); });
  window.addEventListener("blur", releaseRecord);   // the key-up is lost when the window loses focus
  $("btn-mine").addEventListener("click", playMine);
  $("btn-prev").addEventListener("click", () => go(-1));
  $("btn-next").addEventListener("click", () => go(1));
  $("btn-expression").addEventListener("click", () => { cancelHover(); cancelAuto(); if (current()) speak(current().expression, "phrase"); });
  $("expression").addEventListener("mouseenter", prefetchWords);
  $("voice").addEventListener("change", (e) => {
    store.set("voice", e.target.value);
    state.voice = pickVoice();
    if (current()) speak(current().example);
  });

  document.addEventListener("keydown", (e) => {
    if (e.target.closest("select, input, textarea") || e.metaKey || e.ctrlKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (state.view === "home") {
      if (k === "enter") {
        e.preventDefault();
        if (!$("btn-continue").disabled) $("btn-continue").click();
      }
      return;
    }
    if (state.view === "summary") {
      if (k === "enter") { e.preventDefault(); $("btn-sum-primary").click(); }
      return;
    }
    if (state.view !== "practice") return;
    if (e.target.closest("button") && (k === " " || k === "enter")) e.preventDefault();
    if (k === " ") { e.preventDefault(); togglePlay(); }
    else if (k === "enter") { e.preventDefault(); resume(); }
    else if (k === "escape") { cancelAuto(); stopSpeech(); setAutoState("已停下，按回车继续", "idle"); }
    else if (k === "h") peekAnswer();
    else if (k === "e") { if (!recallHidden()) $("btn-expression").click(); }
    else if (k === "r") { if (!e.repeat) pressRecord(); }
    else if (k === "p") playMine();
    else if (k === "s") $("btn-slow").click();
    else if (k === "t") toggleZh();
    else if (k === "a") setAuto(!state.auto);
    else if (k === "arrowright") go(1);
    else if (k === "arrowleft") go(-1);
  });

  setInterval(checkVersion, 3 * 60 * 1000);
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") checkVersion(); });

  if ("speechSynthesis" in window) {
    speechSynthesis.onvoiceschanged = () => { state.voice = pickVoice(); renderVoiceSelect(); };
  }
}

async function init() {
  state.hoverSpeak = store.get("hoverSpeak", true);
  state.soundFx = store.get("soundFx", true);
  state.showHeard = store.get("showHeard", false);
  state.auto = store.get("auto", true);
  wire();
  try {
    const data = await api("/api/items");
    state.items = data.items;
    state.byId = new Map(data.items.map((i) => [i.id, i]));
    state.sections = data.sections;
    state.engine = data.engine;
    state.passScore = data.pass_score;
    state.tts = data.tts;
    state.ttsVersion = data.tts_version;
    state.translation = !!data.translation;
    state.stt = data.stt || "browser";
  } catch (e) {
    toast("题库加载失败：" + e.message, 5000);
    return;
  }
  const eng = $("engine");
  if (state.engine === "azure") {
    loadAzureSdk();
    eng.textContent = "Azure 发音评估";
    eng.title = "Azure 发音评估：音素级准确度、流利度、完整度、语调节奏（韵律）";
  } else {
    eng.textContent = serverStt() ? `${state.stt === "azure" ? "Azure" : "OpenAI"} 识别评分` : "简易评分";
    eng.title = serverStt()
      ? "录音交给服务器识别成文字，再看每个词有没有说到；识别不了时退回浏览器识别"
      : "没有配置 OpenAI 或 Azure：用浏览器语音识别判断每个词有没有被听懂，还不评语调";
  }
  const voiceNames = { azure: "Azure 自然语音", openai: "OpenAI 自然语音" };
  eng.textContent += state.tts ? ` · ${voiceNames[state.tts]}` : " · 浏览器语音";
  renderVoiceSelect();
  switchView("home");
}

document.addEventListener("DOMContentLoaded", init);
