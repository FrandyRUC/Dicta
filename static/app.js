"use strict";

/* ---------- state ---------- */

const state = {
  items: [],
  byId: new Map(),
  sections: [],
  engine: "browser",
  passScore: 85,
  stages: {},
  today: null,        // last /api/today answer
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
  ttsWarned: false,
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
  pauseMs: 2000,      // how long a pause at the end of a sentence ends the recording
};

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function recPrompt() {
  return `🎙 请说，中间想一想没关系，说完停 ${state.pauseMs / 1000} 秒自动结束（也可以按 R）`;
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

function tokens(text) {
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

function ttsUrl(text) {
  return "/api/tts?text=" + encodeURIComponent(text) + "&v=" + (state.ttsVersion || "0");
}

function stopSpeech() {
  if ("speechSynthesis" in window) speechSynthesis.cancel();
  if (state.audio) { state.audio.pause(); state.audio = null; }
  if (state.playing && state.playing.resolve) state.playing.resolve(false);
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
  if (token.kind === "sentence" && token.startedAt && !token.wasPaused && !state.slow) {
    state.modelMs.set(token.text, performance.now() - token.startedAt);
  }
  if (state.playing === token) { state.playing = null; state.audio = null; updatePlayButton(); }
  if (token.resolve) token.resolve(true);
}

function speakBrowser(text, rate, token) {
  if (!("speechSynthesis" in window)) { toast("这个浏览器不支持朗读"); finished(token); return; }
  const u = new SpeechSynthesisUtterance(text);
  if (!state.voice) state.voice = pickVoice();
  if (state.voice) u.voice = state.voice;
  u.lang = "en-US";
  u.rate = rate;
  u.onstart = () => { token.startedAt = performance.now(); };
  u.onpause = () => { token.wasPaused = true; };
  u.onend = () => finished(token);
  u.onerror = () => finished(token);
  speechSynthesis.speak(u);
  updatePlayButton();
}

/* kind: "sentence", "phrase" (the expression) or "word".
   Returns a promise: true when the reading ended, false when it was stopped. */
function speak(text, kind = "sentence") {
  stopSpeech();
  const token = { text, kind };
  const done = new Promise((resolve) => { token.resolve = resolve; });
  state.playing = token;
  if (state.tts) {
    const a = new Audio(ttsUrl(text));
    a.addEventListener("ended", () => finished(token));
    a.addEventListener("playing", () => { if (!token.startedAt) token.startedAt = performance.now(); });
    a.addEventListener("pause", () => { if (!a.ended) token.wasPaused = true; });
    a.addEventListener("play", updatePlayButton);
    a.addEventListener("pause", updatePlayButton);
    a.preservesPitch = true;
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
      speakBrowser(text, browserRate(kind), token);
    };
    a.addEventListener("error", fallback, { once: true });
    a.play().catch((e) => { if (e.name !== "AbortError") fallback(); });
    updatePlayButton();
    return done;
  }
  speakBrowser(text, browserRate(kind), token);
  return done;
}

function browserRate(kind) {
  if (kind === "word") return state.slow ? 0.6 : 0.8;
  return state.slow ? 0.72 : 0.95;
}

/* Warm the audio cache one request at a time; a newer call cancels the older queue. */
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

function prefetch() {
  const s = state.session;
  if (!s) return;
  const nextQ = s.queue[s.pos + 1];
  if (nextQ) loadZh(state.byId.get(nextQ.id));
  if (!state.tts || state.ttsFailed) return;
  const texts = [];
  for (const d of [0, 1]) {
    const q = s.queue[s.pos + d];
    const item = q && state.byId.get(q.id);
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

function celebrate(text, big = false) {
  const el = $("celebrate");
  el.textContent = text;
  el.className = "celebrate" + (big ? " big" : "");
  el.hidden = false;
  void el.offsetWidth;          // restart the animation
  el.classList.add("show");
  clearTimeout(celebrate.t);
  celebrate.t = setTimeout(() => { el.hidden = true; }, big ? 2200 : 1400);
  if (big) confetti();
}

function confetti() {
  const c = $("confetti");
  const ctx = c.getContext("2d");
  c.width = innerWidth; c.height = innerHeight;
  const colors = ["#e8b931", "#0f6b5c", "#f3dfa2", "#d4900f", "#7cc4b2", "#c2410c"];
  const parts = Array.from({ length: 140 }, () => ({
    x: innerWidth / 2 + (Math.random() - 0.5) * 200, y: innerHeight * 0.35,
    vx: (Math.random() - 0.5) * 14, vy: -Math.random() * 14 - 4,
    r: 4 + Math.random() * 5, a: Math.random() * Math.PI, va: (Math.random() - 0.5) * 0.3,
    c: colors[Math.floor(Math.random() * colors.length)],
  }));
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

function popBadge(a) {
  const el = document.createElement("div");
  el.className = "pop";
  el.innerHTML = `<span class="pop-icon">🏅</span><div><b>解锁成就：${escapeHtml(a.title)}</b><small>${escapeHtml(a.desc)}</small></div>`;
  $("pops").appendChild(el);
  fx.badge();
  setTimeout(() => el.classList.add("out"), 3800);
  setTimeout(() => el.remove(), 4400);
}

/* ---------- streak & header ---------- */

function renderStreak(n) {
  const el = $("streak-chip");
  el.textContent = n ? `🔥 连续 ${n} 天` : "🔥 今天开始";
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

async function loadToday() {
  const extra = store.get("extra." + todayKey(), 0);
  state.today = await api("/api/today" + (extra ? `?extra=${extra}` : ""));
  // the extra count belongs to the day it was asked on
  const kept = store.get("extra." + state.today.day, 0);
  if (kept !== extra) state.today = await api("/api/today" + (kept ? `?extra=${kept}` : ""));
  renderStreak(state.today.streak);
}

function renderHome() {
  const t = state.today;
  if (!t) return;
  const c = t.counts;
  const n = t.queue.length;
  const btn = $("btn-start");
  if (n) {
    const parts = [];
    if (c.review) parts.push(`复习 ${c.review}`);
    if (c.new) parts.push(`新句 ${c.new}`);
    if (c.weak) parts.push(`回炉 ${c.weak}`);
    const minutes = Math.max(3, Math.round((n * 45) / 60));
    $("hero-kicker").textContent = t.done ? "今天的任务已完成，这是加练" : "今天的练习";
    $("hero-title").textContent = `${n} 句，约 ${minutes} 分钟`;
    $("hero-plan").textContent = parts.join(" · ");
    btn.textContent = t.attempts_today && !t.done ? "继续今天的练习" : "开始今天的练习";
    btn.dataset.action = "start";
    $("hero-hint").hidden = false;
  } else {
    $("hero-kicker").textContent = t.done ? "今天的任务完成了 ✓" : "今天没有到期的句子";
    $("hero-title").textContent = t.done ? `连续 ${t.streak} 天` : "可以加练一组";
    $("hero-plan").textContent = t.new_left
      ? `还有 ${t.new_left} 个新句没学。想多练就再来一组。`
      : "所有句子都学过了，复习会按时间自动出现。";
    btn.textContent = t.new_left ? "再来一组（+8 新句）" : "回顾进度";
    btn.dataset.action = t.new_left ? "more" : "progress";
    $("hero-hint").hidden = true;
  }
  renderLegend($("legend"));
  renderMap($("home-map"));
}

async function moreRound() {
  const k = "extra." + todayKey();
  store.set(k, store.get(k, 0) + 8);
  await loadToday();
  if (state.today.queue.length) startToday();
  else { renderHome(); toast("没有更多新句了"); }
}

/* ---------- sessions ---------- */

function startToday() {
  if (!state.today || !state.today.queue.length) return;
  startSession({ mode: "today", queue: state.today.queue.map((q) => ({ ...q })), pos: 0 });
}

function startFree(sectionNumber, startId) {
  const queue = state.items.filter((i) => i.section === sectionNumber).map((i) => ({ id: i.id, kind: "free" }));
  if (!queue.length) return;
  const pos = Math.max(0, queue.findIndex((q) => q.id === startId));
  startSession({ mode: "free", section: sectionNumber, queue, pos });
}

function startWord(word) {
  const queue = state.items.filter((i) => units(i.example).includes(word)).map((i) => ({ id: i.id, kind: "free" }));
  if (!queue.length) return;
  startSession({ mode: "word", word, queue, pos: 0 });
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
  };
  switchView("practice");
  renderCard();
  maybeAuto();
}

function current() {
  const s = state.session;
  if (!s) return null;
  const q = s.queue[s.pos];
  return q ? state.byId.get(q.id) : null;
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
  renderCard();
  maybeAuto();
}

/* ---------- practice card ---------- */

const KIND_LABEL = { review: "复习", new: "新学", weak: "回炉", again: "再练一次", free: "自由练习" };

function renderRunbar() {
  const s = state.session;
  const n = s.queue.length;
  $("counter").textContent = `${Math.min(s.pos + 1, n)} / ${n}`;
  $("run-progress").style.width = `${(s.pos / n) * 100}%`;
  let label = "今日练习";
  if (s.mode === "free") {
    const sec = state.sections.find((x) => x.number === s.section);
    label = `自由练习 · 第 ${s.section} 节${sec ? " " + sec.title.split(" — ")[0] : ""}`;
  } else if (s.mode === "word") label = `问题词 “${s.word}”`;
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
  const kind = currentKind();
  const k = $("kind");
  k.textContent = KIND_LABEL[kind] || "";
  k.dataset.kind = kind;
  $("section-label").textContent = `${item.section}. ${item.section_title.split(" — ")[0]}`;
  $("category").textContent = item.category;
  renderWords($("expression-text"), item.expression, null, null);
  $("stress").textContent = item.stress ? `重音：${item.stress}` : "";
  $("meaning").textContent = item.meaning;
  renderZhSentence(item);
  $("note").innerHTML = item.note ? escapeHtml(item.note).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>") : "";
  renderSentence(item, null);
  renderStage(item);
  setAutoState(state.auto ? "" : "手动模式：空格听，R 录音，→ 下一句");
  prefetch();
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
    span.addEventListener("click", () => { cancelHover(); cancelAuto(); speak(part, "word"); });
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
  setAutoState("🔊 先听标准发音", "listen");
  const ended = await speak(item.example);
  if (gen !== state.autoGen || !state.auto || !ended) return;
  await sleep(250);
  if (gen !== state.autoGen || !state.auto) return;
  await startRecording();
}

function autoLater(fn, ms) {
  const gen = state.autoGen;
  clearTimeout(state.autoTimer);
  state.autoTimer = setTimeout(() => { if (gen === state.autoGen && state.auto) fn(); }, ms);
}

function setAuto(on) {
  state.auto = on;
  store.set("auto", on);
  if (on) { toast(`自动模式：听完自动录音，说完停 ${state.pauseMs / 1000} 秒自动打分`); maybeAuto(); }
  else if (state.recording) { cancelAuto(); setAutoState("🎙 录音中，按 R 结束", "rec"); }
  else { cancelAuto(); setAutoState("手动模式：空格听，R 录音，→ 下一句"); }
  renderAutoButton();
}

function renderAutoButton() {
  const b = $("btn-auto");
  b.classList.toggle("on", state.auto);
  b.textContent = state.auto ? "自动 开" : "自动 关";
}

/* Enter: carry on from wherever the loop stopped */
function resume() {
  if (state.recording) return;
  const r = $("result");
  if (!r.hidden && state.lastPassed) { go(1); return; }
  if (state.auto) autoRun(); else speak(current().example);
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
  fx.recStart();            // before the mic opens, so the beep is not recorded
  await sleep(180);
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch (e) {
    toast("拿不到麦克风权限：" + e.message, 4000);
    setAutoState("拿不到麦克风，检查浏览器权限后按回车继续", "idle");
    return;
  }
  const rec = { stream, chunks: [], heard: [], recognition: null, item: current(), gen: state.autoGen, noSpeech: false };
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
      r.interimResults = true;
      rec.interim = "";
      r.onresult = (e) => {
        let interim = "";
        for (let i = e.resultIndex; i < e.results.length; i++) {
          if (e.results[i].isFinal) rec.heard.push(e.results[i][0].transcript);
          else interim += e.results[i][0].transcript + " ";
        }
        rec.interim = interim;
        if (rec.vad) rec.vad.setReachedEnd(reachedEnd(rec.item.example, heardText(rec)));
      };
      // Chrome ends recognition on its own after a pause; restart it while
      // still recording so words after the pause are heard too.
      rec.recogDone = new Promise((resolve) => {
        r.onend = () => {
          if (state.recording === rec) { try { r.start(); return; } catch { /* fall through */ } }
          resolve();
        };
      });
      r.onerror = (e) => { if (e.error === "not-allowed" || e.error === "service-not-allowed") rec.recogFailed = true; };
      try { r.start(); rec.recognition = r; } catch { rec.recognition = null; }
    }
  }
  state.recording = rec;
  setRecordButton(true);
  setAutoState(state.auto ? recPrompt() : "🎙 录音中，按 R 结束", "rec");
  watchLevel(rec);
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
  ctx.createMediaStreamSource(rec.stream).connect(an);
  const buf = new Float32Array(an.fftSize);
  const vad = createVad({
    silenceMs: state.pauseMs,
    expectedMs: expectedSpeakingMs(rec.item.example, state.modelMs.get(rec.item.example)),
  });
  rec.vad = vad;
  $("level").hidden = false;
  let shown = "";
  const tick = () => {
    if (state.recording !== rec) { $("level").hidden = true; return; }
    an.getFloatTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    const rms = Math.sqrt(sum / buf.length);
    const r = vad.step(rms, performance.now());
    $("level-bar").style.width = `${Math.min(100, rms * 600)}%`;
    $("level").classList.toggle("voice", !!r.loud);
    if (state.auto) {
      if (r.action === "nospeech") { rec.noSpeech = true; stopRecording(); return; }
      if (r.action === "stop") { stopRecording(); return; }
      // tell the user a pause is being timed, so carrying on keeps it going
      const msg = r.stopsIn !== null
        ? `停顿中… ${(r.stopsIn / 1000).toFixed(1)} 秒后结束，接着说就不会停`
        : recPrompt();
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
  setRecordButton(false);
  $("level").hidden = true;
  rec.recorder.stop();
  if (rec.recognition) rec.recognition.stop();
  await rec.stopped;
  rec.stream.getTracks().forEach((t) => t.stop());
  if (rec.ctx) rec.ctx.close().catch(() => {});
  const blob = new Blob(rec.chunks, { type: rec.recorder.mimeType || "audio/webm" });
  setMine(blob);

  if (rec.noSpeech) {
    if (rec.recognition) rec.recognition.abort?.();
    state.idleReason = "silence";
    setAutoState("没听到声音，自动模式先停在这里。准备好了按回车继续", "idle");
    return;
  }
  setAutoState("打分中…", "busy");
  showPending();
  try {
    const result = state.engine === "azure"
      ? await assessAzure(blob, rec.item)
      : await assessBrowser(rec);
    if (!result) { setAutoState(""); return; }
    showResult(rec.item, result);
    if (result.noSpeech) {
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
        problem_words: result.problemWords,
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
    if (s && s.combo >= 2) { fx.combo(s.combo); celebrate(`一次过 ×${s.combo}`); }
    else fx.pass();
  }
  if (saved && saved.achievements.length) {
    for (const a of saved.achievements) { if (s) s.badges.push(a); setTimeout(() => popBadge(a), 600); }
    pause += 500;
  }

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
    setAutoState("达标 ✓ 马上下一句", "pass");
    autoLater(() => go(1), pause);
  } else if (state.visitTries < 2) {
    setAutoState("再听一遍，再读一次", "again");
    autoLater(autoRun, pause + 300);
  } else {
    requeue(item.id);
    setAutoState("先放过，过几句再回来练", "again");
    autoLater(() => go(1), pause + 400);
  }
}

/* Put a sentence back a few places later, once per session. */
function requeue(id) {
  const s = state.session;
  if (!s || s.requeued.has(id)) return;
  s.requeued.add(id);
  const at = Math.min(s.pos + 4, s.queue.length);
  s.queue.splice(at, 0, { id, kind: "again" });
  renderRunbar();
}

function uploadRecording(itemId, blob, score) {
  if (!blob || !blob.size) return;
  const fd = new FormData();
  fd.append("item_id", itemId);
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

/* Has the speaker got to the end of the sentence? Most words heard, including
   one of the last two. */
function reachedEnd(sentence, heard) {
  const target = units(sentence);
  const got = units(heard);
  if (!target.length || !got.length) return false;
  const m = lcsMatch(target, got);
  const n = target.length;
  return m.size >= 0.6 * n && (m.has(n - 1) || m.has(n - 2));
}

async function assessBrowser(rec) {
  if (!rec.recognition) {
    showError("这个浏览器不支持语音识别，没法打分。请用 Chrome 或 Safari，或者配置 Azure。");
    return null;
  }
  await Promise.race([rec.recogDone, sleep(1500)]);
  const target = units(rec.item.example);
  const heard = units(heardText(rec));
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
    message: "简易评分：只判断每个词有没有被听懂，还不评语调（v0.3 加上）。",
  };
}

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
    const v = Math.max(-1, Math.min(1, f32[i]));
    i16[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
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
  if (score >= state.passScore) return "good";
  if (score >= 70) return "ok";
  return "low";
}

function hideResult() {
  $("result").hidden = true;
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
  big.textContent = r.score;
  big.dataset.band = band(r.score);
  big.classList.remove("pop-in"); void big.offsetWidth; big.classList.add("pop-in");
  const subs = [["准确度", r.accuracy], ["流利度", r.fluency], ["完整度", r.completeness], ["韵律", r.prosody]]
    .filter(([, v]) => v !== null && v !== undefined);
  $("subscores").innerHTML = subs.map(([label, v]) =>
    `<div class="sub"><span>${label}</span><div class="bar"><i style="width:${v}%" data-band="${band(v)}"></i></div><b>${v}</b></div>`,
  ).join("");
  $("result-msg").textContent = r.message || "";
  if (item === current()) renderSentence(item, r.problems);
}

/* ---------- finishing a round ---------- */

async function finishSession(completed) {
  const s = state.session;
  if (!s) return;
  cancelAuto();
  stopSpeech();
  if (state.recording) await stopRecording();
  s.completed = completed;
  if (s.mode === "today" && completed && s.done.size) {
    try {
      const r = await api("/api/day-done", { method: "POST" });
      renderStreak(r.streak);
      for (const a of r.achievements) { s.badges.push(a); setTimeout(() => popBadge(a), 900); }
    } catch (e) { toast(e.message); }
  }
  let sum = null;
  try { sum = await api("/api/summary"); await loadToday(); } catch (e) { toast(e.message); }
  renderSummary(s, sum);
  switchView("summary");
  if (completed && s.done.size) {
    fx.stageUp();
    if (s.mode === "today") confetti();
  }
}

function renderSummary(s, sum) {
  const nextSec = s.mode === "free"
    ? state.sections.find((x) => x.number > s.section) : null;
  let title = "先练到这里";
  if (s.completed) {
    if (s.mode === "today") title = "今天的练习完成了 🎉";
    else if (s.mode === "free") title = `第 ${s.section} 节练完了 🎉`;
    else title = `“${s.word}” 这一组练完了`;
  }
  $("sum-title").textContent = title;
  const mins = Math.max(1, Math.round((Date.now() - s.started) / 60000));
  $("sum-sub").textContent = s.done.size
    ? `这一组用了大约 ${mins} 分钟。` : "这一组还没有录音。";

  const streakN = sum ? sum.streak : 0;
  $("sum-stats").innerHTML = [
    ["练了", `${s.done.size} 句`],
    ["达标", `${s.passed.size} 句`],
    ["最多连续一次过", `${s.bestCombo} 句`],
    ["连续", `${streakN} 天 🔥`],
  ].map(([k, v]) => `<div class="stat"><span>${k}</span><b>${v}</b></div>`).join("");

  // biggest improvement, with first and latest recording
  const best = sum && sum.best;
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

  const badges = $("sum-badges");
  if (s.badges.length) {
    badges.hidden = false;
    badges.innerHTML = `<h2>新成就</h2><div class="badges">${s.badges.map(badgeHtml).join("")}</div>`;
  } else badges.hidden = true;

  const primary = $("btn-sum-primary");
  if (s.mode === "free" && s.completed && nextSec) {
    primary.textContent = `继续第 ${nextSec.number} 节`;
    primary.onclick = () => startFree(nextSec.number);
  } else if (s.mode === "today" && !s.completed) {
    primary.textContent = "接着练";
    primary.onclick = async () => { await loadToday(); startToday(); };
  } else if (state.today && state.today.new_left) {
    primary.textContent = "再来一组（+8 新句）";
    primary.onclick = moreRound;
  } else {
    primary.textContent = "回顾进度";
    primary.onclick = () => switchView("progress");
  }
}

function badgeHtml(a) {
  return `<div class="badge"><span>🏅</span><b>${escapeHtml(a.title)}</b><small>${escapeHtml(a.desc)}</small></div>`;
}

/* ---------- progress view ---------- */

async function renderProgress() {
  const p = await api("/api/progress");
  const t = p.totals;
  renderStreak(p.streak);
  $("stats").innerHTML = [
    ["★★ 说顺", `${t.stages[2] + t.stages[3] + t.stages[4]} / ${t.total}`],
    ["★ 会读", `${t.stages[1]}`],
    ["连续", `${p.streak} 天`],
    ["今天录音", `${p.today} 次`],
  ].map(([k, v]) => `<div class="stat"><span>${k}</span><b>${v}</b></div>`).join("");

  renderLegend($("legend2"));
  renderMap($("progress-map"));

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

  const locked = Math.max(0, p.achievements_total - p.achievements.length);
  $("badges").innerHTML = p.achievements.map(badgeHtml).join("") +
    (locked ? `<div class="badge locked"><span>🔒</span><b>还有 ${locked} 个</b><small>练下去就知道是什么</small></div>` : "");

  const words = $("problem-words");
  words.innerHTML = p.problem_words.length
    ? p.problem_words.map((w) => `<button class="word" data-word="${escapeHtml(w.word)}">${escapeHtml(w.word)} <small>${w.count}</small></button>`).join("")
    : `<p class="hint">还没有数据，先去练几句。</p>`;
}

/* ---------- views & wiring ---------- */

function switchView(name) {
  state.view = name;
  for (const t of document.querySelectorAll(".tab"))
    t.classList.toggle("active", t.dataset.view === name || (name !== "progress" && t.dataset.view === "home"));
  for (const v of ["home", "practice", "summary", "progress"]) $("view-" + v).hidden = v !== name;
  if (name !== "practice") { cancelAuto(); stopSpeech(); }
  if (name === "progress") renderProgress().catch((e) => toast(e.message));
  if (name === "home") loadToday().then(renderHome).catch((e) => toast(e.message));
}

async function leavePractice() {
  if (state.recording) await stopRecording();
  if (state.session && state.session.done.size) await finishSession(false);
  else switchView("home");
}

function playRecording(path) {
  stopSpeech();
  new Audio(`/api/recordings/${path}`).play().catch(() => toast("这段录音没找到"));
}

function wire() {
  for (const t of document.querySelectorAll(".tab")) t.addEventListener("click", () => {
    if (state.view === "practice" && state.session && state.session.done.size) {
      leavePractice().then(() => { if (t.dataset.view === "progress") switchView("progress"); });
      return;
    }
    switchView(t.dataset.view);
  });
  $("btn-start").addEventListener("click", () => {
    const a = $("btn-start").dataset.action;
    if (a === "more") moreRound();
    else if (a === "progress") switchView("progress");
    else startToday();
  });
  for (const id of ["home-map", "progress-map"]) {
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
  $("problem-words").addEventListener("click", (e) => {
    const b = e.target.closest(".word"); if (b) startWord(b.dataset.word);
  });
  $("sum-best").addEventListener("click", (e) => {
    const r = e.target.closest("[data-rec]"); if (r) playRecording(r.dataset.rec);
    const m = e.target.closest("[data-model]");
    if (m) { const it = state.byId.get(m.dataset.model); if (it) speak(it.example); }
  });
  $("btn-sum-home").addEventListener("click", () => switchView("home"));

  $("btn-auto").addEventListener("click", () => setAuto(!state.auto));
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
  $("pause-ms").value = String(state.pauseMs);
  $("pause-ms").addEventListener("change", (e) => {
    state.pauseMs = Number(e.target.value);
    store.set("pauseMs", state.pauseMs);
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
  $("btn-record").addEventListener("click", toggleRecording);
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
      if (k === "enter") { e.preventDefault(); $("btn-start").click(); }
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
    else if (k === "e") $("btn-expression").click();
    else if (k === "r") toggleRecording();
    else if (k === "p") playMine();
    else if (k === "s") $("btn-slow").click();
    else if (k === "t") toggleZh();
    else if (k === "a") setAuto(!state.auto);
    else if (k === "arrowright") go(1);
    else if (k === "arrowleft") go(-1);
  });

  if ("speechSynthesis" in window) {
    speechSynthesis.onvoiceschanged = () => { state.voice = pickVoice(); renderVoiceSelect(); };
  }
}

async function init() {
  state.hoverSpeak = store.get("hoverSpeak", true);
  state.soundFx = store.get("soundFx", true);
  state.auto = store.get("auto", true);
  state.pauseMs = [1500, 2000, 3000].includes(store.get("pauseMs", 2000)) ? store.get("pauseMs", 2000) : 2000;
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
    eng.title = "没有配置 Azure：用浏览器语音识别判断每个词有没有被听懂，还不评语调";
  }
  const voiceNames = { azure: "Azure 自然语音", openai: "OpenAI 自然语音" };
  eng.textContent += state.tts ? ` · ${voiceNames[state.tts]}` : " · 浏览器语音";
  renderVoiceSelect();
  switchView("home");
}

document.addEventListener("DOMContentLoaded", init);
