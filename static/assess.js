"use strict";

/* ---------- monthly assessment ----------
   Three fixed questions (assess.py), answered from scratch with nothing to read
   from. Each answer is recorded and kept; the server writes down what was said
   and counts the words; the page measures the silences from the audio itself.
   Every month the same questions, so the numbers can be put side by side.
   What was heard is not shown unless "显示识别到的文字" is on. */

const PAUSE_S = 0.5;        // a silence this long inside an answer is a pause
const LONG_PAUSE_S = 2;     // this long: searching for words

/* Speech span and pauses, from the loudness of 20 ms frames of one answer.
   The noise floor is taken from the quietest frames, so a quiet room and a
   noisy one are judged alike; blips under 0.1 s (a click, a breath) are not speech. */
function speechStats(rms, frameS = 0.02) {
  if (!rms.length) return { speech_s: 0, pauses: 0, long_pauses: 0, longest_pause_s: 0 };
  const sorted = Float32Array.from(rms).sort();
  const floor = sorted[Math.floor(sorted.length * 0.1)];
  const thr = Math.max(0.006, floor * 3.2);
  const voiced = Array.from(rms, (v) => v > thr);
  const minRun = Math.round(0.1 / frameS);
  for (let i = 0; i < voiced.length;) {          // drop voiced blips that are too short
    if (!voiced[i]) { i++; continue; }
    let j = i;
    while (j < voiced.length && voiced[j]) j++;
    if (j - i < minRun) voiced.fill(false, i, j);
    i = j;
  }
  const first = voiced.indexOf(true), last = voiced.lastIndexOf(true);
  if (first < 0) return { speech_s: 0, pauses: 0, long_pauses: 0, longest_pause_s: 0 };
  let pauses = 0, long = 0, longest = 0;
  for (let i = first; i <= last;) {
    if (voiced[i]) { i++; continue; }
    let j = i;
    while (j <= last && !voiced[j]) j++;
    const sec = (j - i) * frameS;
    if (sec >= PAUSE_S) { pauses++; if (sec >= LONG_PAUSE_S) long++; longest = Math.max(longest, sec); }
    i = j;
  }
  return {
    speech_s: Math.round((last - first + 1) * frameS * 10) / 10,
    pauses, long_pauses: long, longest_pause_s: Math.round(longest * 10) / 10,
  };
}

if (typeof module !== "undefined") { module.exports = { speechStats }; }

const assessState = { data: null, run: null, qi: 0, listens: 0, textShown: false, rec: null };

function fmtClock(s) {
  s = Math.max(0, Math.round(s));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function shortDay(iso) {
  const [, m, d] = iso.split("-").map(Number);
  return `${m}月${d}日`;
}

async function loadAssessment() {
  assessState.data = await api("/api/assessment");
  return assessState.data;
}

/* The line on the progress page. */
async function renderAssessEntry() {
  let d;
  try { d = await loadAssessment(); } catch { return; }
  const runs = d.runs;
  const text = $("assess-entry-text");
  if (!runs.length) {
    text.textContent = "还没录过。第一次测评就是你的基线，以后大约每 4 周录一次，对照它看进步。大约 8 分钟。";
    $("btn-assess-open").textContent = "录基线";
    return;
  }
  const last = runs[0].day;
  const days = Math.floor((Date.now() - new Date(last + "T00:00").getTime()) / 86400000);
  text.textContent = `上次：${shortDay(last)}，一共测过 ${runs.length} 次。` +
    (days >= 28 ? "可以再测一次了。" : `下次大约在 ${28 - Math.max(0, days)} 天后。`);
  $("btn-assess-open").textContent = days >= 28 ? "开始测评" : "看结果";
}

async function openAssessment() {
  stopSpeech();
  switchView("assess");
  $("assess-run").hidden = true;
  $("assess-home").hidden = false;
  try { await loadAssessment(); } catch (e) { toast(e.message); return; }
  renderAssessResults();
}

/* Measures of the last four sittings side by side, one table per question. */
function renderAssessResults() {
  const d = assessState.data;
  const box = $("assess-results");
  $("btn-assess-start").textContent = d.runs.length ? "再测一次" : "开始测评（录基线）";
  if (!d.runs.length) { box.innerHTML = ""; return; }
  const runs = d.runs.slice(0, 4).reverse();            // oldest of them on the left
  const rows = [
    ["说话时长", (a) => fmtClock(a.speech_s ?? 0)],
    ["语速（词/分）", (a) => a.wpm ?? "—"],
    ["每分钟停顿", (a) => a.pauses_per_min ?? "—"],
    ["2 秒以上的停顿", (a) => a.long_pauses ?? "—"],
    ["平均每段说几个词", (a) => a.mean_run ?? "—"],
    ["听题次数", (a) => a.listens ?? "—"],
    ["看了题目文字", (a) => (a.text_shown ? "看了" : "没看")],
  ];
  const head = `<tr><th></th>${runs.map((r, i) => `<th>${shortDay(r.day)}${i === 0 && r === d.runs[d.runs.length - 1] ? "<small>基线</small>" : ""}</th>`).join("")}</tr>`;
  box.innerHTML = `<h2>结果</h2>
    <p class="hint">语速和停顿是 C1 最看得出来的地方：语速稳步上去、2 秒以上的停顿（卡住找词）变少、每段能连着说的词变多，就是在进步。下面的数字只和自己比。</p>` +
    d.questions.map((q) => {
      const ans = runs.map((r) => r.answers.filter((a) => a.question === q.id).pop());
      const body = rows.map(([label, f]) => `<tr><th>${label}</th>${ans.map((a) => `<td>${a ? f(a) : "—"}</td>`).join("")}</tr>`).join("");
      const play = `<tr><th>回放</th>${ans.map((a) => `<td>${a ? `<button class="btn small" data-play="${a.id}">▶</button>` +
        (state.showHeard && a.has_transcript ? ` <button class="btn small" data-said="${a.id}">文字</button>` : "") : ""}</td>`).join("")}</tr>`;
      return `<div class="assess-q"><h3>${escapeHtml(q.kind)} <small>${escapeHtml(q.text)}</small></h3>
        <table class="assess-table">${head}${body}${play}</table></div>`;
    }).join("") + `<p class="said" id="assess-said" hidden></p>`;
}

async function startAssessment() {
  stopSpeech();
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  assessState.run = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}T${pad(now.getHours())}:${pad(now.getMinutes())}`;
  assessState.qi = 0;
  $("assess-home").hidden = true;
  $("assess-run").hidden = false;
  showAssessQuestion();
}

function currentQuestion() {
  return assessState.data.questions[assessState.qi];
}

function showAssessQuestion() {
  const q = currentQuestion();
  const n = assessState.data.questions.length;
  assessState.listens = 0;
  assessState.textShown = false;
  $("assess-kicker").textContent = `第 ${assessState.qi + 1}/${n} 题 · ${q.kind} · 限时 ${q.limit_s / 60} 分钟`;
  $("assess-text").textContent = q.text;
  $("assess-text").hidden = true;
  $("btn-assess-show").disabled = false;
  $("assess-before").hidden = false;
  $("assess-recording").hidden = true;
  $("assess-status").textContent = "先听题。";
  listenQuestion();
}

async function listenQuestion() {
  assessState.listens++;
  const how = await speak(currentQuestion().text, "sentence");
  if (how === "ended" && !assessState.rec) $("assess-status").textContent = "想好了就点「开始回答」。时间从点下去开始算。";
}

async function startAssessAnswer() {
  if (assessState.rec) return;
  stopSpeech();
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch (e) {
    toast("拿不到麦克风权限：" + e.message, 4000);
    return;
  }
  const q = currentQuestion();
  const recorder = new MediaRecorder(stream);
  const chunks = [];
  recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  const stopped = new Promise((resolve) => { recorder.onstop = resolve; });
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const an = ctx.createAnalyser();
  an.fftSize = 2048;
  ctx.createMediaStreamSource(stream).connect(an);
  const buf = new Float32Array(an.fftSize);
  const rec = { stream, recorder, chunks, stopped, ctx, started: performance.now(), q, cancelled: false };
  assessState.rec = rec;
  recorder.start(1000);
  fx.recStart && fx.recStart();
  $("assess-before").hidden = true;
  $("assess-recording").hidden = false;
  $("assess-limit").textContent = `/ ${fmtClock(q.limit_s)}`;
  $("assess-status").textContent = "在答。不用急，想一想再说也没关系。";
  rec.tick = setInterval(() => {
    const s = (performance.now() - rec.started) / 1000;
    $("assess-time").textContent = fmtClock(s);
    an.getFloatTimeDomainData(buf);
    let sum = 0;
    for (const v of buf) sum += v * v;
    $("assess-level").style.width = Math.min(100, Math.sqrt(sum / buf.length) * 600) + "%";
    if (typeof markActive === "function") markActive();      // answering counts as time in use
    if (s >= q.limit_s) { toast("时间到"); finishAssessAnswer(); }
  }, 200);
}

function closeAssessRec(rec) {
  clearInterval(rec.tick);
  if (rec.recorder.state !== "inactive") rec.recorder.stop();
  rec.stream.getTracks().forEach((t) => t.stop());
  rec.ctx.close().catch(() => {});
  if (assessState.rec === rec) assessState.rec = null;
}

/* Leaving the page in the middle of an answer drops it. */
function cancelAssessAnswer() {
  const rec = assessState.rec;
  if (!rec) return;
  rec.cancelled = true;
  closeAssessRec(rec);
}

/* Loudness of 20 ms frames of a recording, decoded in full. */
async function frameLoudness(blob) {
  const ctx = new OfflineAudioContext(1, 1, 44100);
  const audio = await ctx.decodeAudioData(await blob.arrayBuffer());
  const data = audio.getChannelData(0);
  const win = Math.round(audio.sampleRate * 0.02);
  const out = new Float32Array(Math.floor(data.length / win));
  for (let f = 0; f < out.length; f++) {
    let sum = 0;
    for (let i = f * win; i < (f + 1) * win; i++) sum += data[i] * data[i];
    out[f] = Math.sqrt(sum / win);
  }
  return out;
}

async function finishAssessAnswer() {
  const rec = assessState.rec;
  if (!rec) return;
  const answerS = (performance.now() - rec.started) / 1000;
  closeAssessRec(rec);
  await rec.stopped;
  if (rec.cancelled) return;
  $("assess-recording").hidden = true;
  $("assess-status").textContent = "保存中，正在把你说的话写下来……（长回答要十几秒）";
  const blob = new Blob(rec.chunks, { type: rec.recorder.mimeType || "audio/webm" });
  let stats = { speech_s: null, pauses: null, long_pauses: null, longest_pause_s: null };
  try { stats = speechStats(await frameLoudness(blob)); } catch (e) { console.warn("could not measure pauses:", e); }
  if (stats.speech_s !== null && stats.speech_s < 1) {
    $("assess-status").textContent = "几乎没录到说话的声音。检查一下麦克风，再答一次这道题。";
    $("assess-before").hidden = false;
    return;
  }
  const form = new FormData();
  form.append("run", assessState.run);
  form.append("question", rec.q.id);
  form.append("audio", blob, "answer");
  form.append("answer_s", answerS.toFixed(1));
  for (const [k, v] of Object.entries(stats)) if (v !== null) form.append(k, String(v));
  form.append("listens", String(assessState.listens));
  form.append("text_shown", assessState.textShown ? "1" : "0");
  if (typeof addSpeech === "function" && stats.speech_s) addSpeech(stats.speech_s * 1000);
  try {
    const r = await fetch("/api/assessment", { method: "POST", body: form });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `HTTP ${r.status}`);
    const res = await r.json();
    if (!res.transcribed) toast("录音存好了，但没能写下说了什么（语速算不出来），可以稍后重试", 4000);
  } catch (e) {
    $("assess-status").textContent = `没存上：${e.message}。再答一次这道题，或者稍后再测。`;
    $("assess-before").hidden = false;
    return;
  }
  assessState.qi++;
  if (assessState.qi < assessState.data.questions.length) { showAssessQuestion(); return; }
  fx.stageUp && fx.stageUp();
  toast("测评完成 ✓", 2500);
  await loadAssessment();
  $("assess-run").hidden = true;
  $("assess-home").hidden = false;
  renderAssessResults();
}

async function playAssessAnswer(id) {
  stopSpeech();
  const a = new Audio(`/api/assessment/${id}/audio`);
  state.audio = a;
  a.play().catch((e) => toast("放不了：" + e.message));
}

async function showAssessSaid(id) {
  const r = await api(`/api/assessment/${id}/transcript`);
  const el = $("assess-said");
  el.textContent = "识别到：" + r.text;
  el.hidden = false;
}

function wireAssessment() {
  $("btn-assess-open").addEventListener("click", openAssessment);
  $("btn-assess-start").addEventListener("click", startAssessment);
  $("btn-assess-listen").addEventListener("click", listenQuestion);
  $("btn-assess-show").addEventListener("click", () => {
    assessState.textShown = true;
    $("assess-text").hidden = false;
    $("btn-assess-show").disabled = true;
  });
  $("btn-assess-answer").addEventListener("click", startAssessAnswer);
  $("btn-assess-done").addEventListener("click", finishAssessAnswer);
  $("assess-results").addEventListener("click", (e) => {
    const b = e.target.closest("button");
    if (!b) return;
    if (b.dataset.play) playAssessAnswer(b.dataset.play);
    if (b.dataset.said) showAssessSaid(b.dataset.said);
  });
}

if (typeof document !== "undefined") document.addEventListener("DOMContentLoaded", wireAssessment);
