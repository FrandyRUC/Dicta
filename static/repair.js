"use strict";

/* ---------- the repair step of a Part 2 answer (docs/UNITS.md, section 44) ----------
   After the feedback, each marked sentence (at most two) is practised in its
   corrected form, twice over:

   1. shadow: hear it, say it; with Azure it is scored against the sentence, and a
      pass or two tries moves on (without Azure: hear it, say it once, no score);
   2. from Chinese: its Chinese is shown, it is said in English and judged on
      meaning, like recall (skipped when OpenAI is not set up).

   Then the answer view goes on to answering the question again. Nothing here is
   saved or scheduled: the repair step has no entry of its own. Needs app.js
   (speak, assessAzure, transcribe, api, diffHtml) and vad.js. */

const REPAIR = { shadowTries: 2, msPerWord: 420 };

const rep = { active: false, list: [], i: 0, step: "", tries: 0, gen: 0, rec: null, resolve: null, chinese: "", next: null };

/* Practise the corrected sentences; resolves when done or left. */
function runRepair(marks) {
  return new Promise((resolve) => {
    Object.assign(rep, { active: true, list: marks.filter((m) => m.better), i: 0, resolve, gen: rep.gen + 1 });
    $("ans-repair").hidden = false;
    $("ans-card").classList.add("repairing");
    if (!rep.list.length) { endRepair(); return; }
    repairShadowStart();
  });
}

function repairPanel(html) {
  const m = rep.list[rep.i];
  $("ans-repair").innerHTML = `<div class="repair-head">修第 ${rep.i + 1} / ${rep.list.length} 句 · ${rep.step === "shadow" ? "跟读" : "看中文说英文"}</div>${html}`;
  return m;
}

function repairButtons(main) {
  ansButtons({ main });
}

async function repairShadowStart() {
  rep.step = "shadow";
  rep.tries = 0;
  repairShadowTry();
}

async function repairShadowTry() {
  const gen = ++rep.gen;
  const m = repairPanel(`<p class="repair-sentence">${escapeHtml(rep.list[rep.i].better)}</p>`);
  repairButtons("");
  ansStatus("🔊 先听一遍改好的说法…", "listen");
  await speak(m.better, "sentence");
  if (gen !== rep.gen || !rep.active) return;
  ansStatus("🎙 跟着读一遍，读完停一下就结束", "rec");
  const blob = await repairRecord(m.better, gen);
  if (gen !== rep.gen || !rep.active) return;
  rep.tries++;
  if (!blob) {
    ansStatus("没听到声音。按回车再读一遍", "idle");
    rep.next = repairShadowTry;
    repairButtons("再读一遍 <kbd>⏎</kbd>");
    return;
  }
  if (state.engine !== "azure") {
    ansStatus("读过了。按回车下一步", "pass");
    rep.next = repairAfterShadow;
    repairButtons("下一步 <kbd>⏎</kbd>");
    return;
  }
  ansStatus("打分中…", "busy");
  let out = null;
  try { out = await assessAzure(blob, { example: m.better }); } catch (e) { console.warn("repair scoring failed", e); }
  if (gen !== rep.gen || !rep.active) return;
  if (!out || out.noSpeech) {
    ansStatus(out ? "没识别到语音。按回车再读一遍" : "这次没打上分。按回车下一步", "idle");
    rep.next = out ? repairShadowTry : repairAfterShadow;
    repairButtons(out ? "再读一遍 <kbd>⏎</kbd>" : "下一步 <kbd>⏎</kbd>");
    return;
  }
  const pass = out.score >= state.passScore;
  const words = tokens(m.better).map((w, k) => `<span class="${out.problems.has(k) ? "w bad" : "w"}">${escapeHtml(w)}</span>`).join(" ");
  repairPanel(`<p class="repair-sentence">${words}</p>
    <p class="repair-score ${pass ? "pass" : "again"}">${out.score} 分${pass ? " ✓" : `（${state.passScore} 分过）`}</p>`);
  if (pass) fx.pass();
  if (pass || rep.tries >= REPAIR.shadowTries) {
    ansStatus(pass ? "读顺了 ✓ 按回车下一步" : "红色的词再留意一下。按回车下一步", pass ? "pass" : "again");
    rep.next = repairAfterShadow;
    repairButtons("下一步 <kbd>⏎</kbd>");
  } else {
    ansStatus("红色的词读得不准。按回车再读一遍", "again");
    rep.next = repairShadowTry;
    repairButtons("再读一遍 <kbd>⏎</kbd>");
  }
}

function repairAfterShadow() {
  if (state.stt === "openai") repairFromChinese();
  else repairNext();
}

async function repairFromChinese() {
  rep.step = "recall";
  const gen = ++rep.gen;
  const m = rep.list[rep.i];
  repairPanel(`<p class="hint">正在准备中文…</p>`);
  repairButtons("");
  ansStatus("", "busy");
  let zh = "";
  try {
    zh = (await api("/api/repair/chinese", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: m.better }) })).zh || "";
  } catch (e) { console.warn("repair translation failed", e); }
  if (gen !== rep.gen || !rep.active) return;
  if (!zh) { toast("中文没拿到，跳过这一步", 2500); repairNext(); return; }
  rep.chinese = zh;
  repairPanel(`<p class="repair-zh">${escapeHtml(zh)}</p>`);
  ansStatus("🎙 看中文，用英文说出来，换个说法也行", "rec");
  const blob = await repairRecord(m.better, gen);
  if (gen !== rep.gen || !rep.active) return;
  if (!blob) {
    repairPanel(`<p class="repair-zh">${escapeHtml(zh)}</p><p class="repair-sentence">${escapeHtml(m.better)}</p>`);
    ansStatus("没听到声音。按回车下一步", "idle");
    rep.next = repairNext;
    repairButtons("下一步 <kbd>⏎</kbd>");
    return;
  }
  ansStatus("正在判断…", "busy");
  let said = "", out = null, error = "";
  try {
    said = (await transcribe(blob, m.better)) || "";
    if (said.trim()) {
      out = await api("/api/repair/judge", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target: m.better, chinese: zh, said }) });
    } else error = "没转写出来";
  } catch (e) { error = e.message; }
  if (gen !== rep.gen || !rep.active) return;
  const parts = [`<p class="repair-zh">${escapeHtml(zh)}</p>`];
  if (out) {
    const ok = out.passed_meaning;
    parts.push(`<p class="repair-score ${ok ? "pass" : "again"}">意思 ${out.meaning} 分${ok ? " ✓" : ""}</p>`);
    if (out.corrected && hasChanges(said, out.corrected)) {
      parts.push(`<p class="fb-said">${diffHtml(said, out.corrected)}</p>`);
    } else parts.push(`<p class="fb-said">${escapeHtml(said)}</p>`);
    for (const tip of out.tips || []) parts.push(`<p class="talk-tip">${escapeHtml(tip)}</p>`);
    if (ok) fx.pass();
  } else {
    parts.push(`<p class="talk-note">这次没判断（${escapeHtml(error || "出了点问题")}）</p>`);
  }
  parts.push(`<p class="repair-sentence fb-better">${escapeHtml(m.better)} <button class="btn small ans-play" data-say="${escapeHtml(m.better)}" title="听一下">🔊</button></p>`);
  repairPanel(parts.join(""));
  ansStatus("按回车下一步", out && out.passed_meaning ? "pass" : "again");
  rep.next = repairNext;
  repairButtons("下一步 <kbd>⏎</kbd>");
}

function repairNext() {
  rep.i++;
  if (rep.i >= rep.list.length) { endRepair(); return; }
  repairShadowStart();
}

function endRepair() {
  rep.gen++;
  if (rep.rec) closeRepairRec(rep.rec);
  rep.active = false;
  rep.next = null;
  $("ans-repair").hidden = true;
  $("ans-repair").innerHTML = "";
  $("ans-card").classList.remove("repairing");
  const resolve = rep.resolve;
  rep.resolve = null;
  if (resolve) resolve();
}

/* Enter, or the big button, while repairing. */
function repairMain() {
  if (!rep.active) return;
  if (rep.rec) { rep.rec.stop(); return; }
  const next = rep.next;
  rep.next = null;
  if (next) { stopSpeech(); next(); }
}

function cancelRepair() {
  if (!rep.active) return;
  rep.resolve = null;          // leaving the question: nothing follows
  endRepair();
}

function closeRepairRec(r) {
  if (r.recorder && r.recorder.state !== "inactive") r.recorder.stop();
  r.stream.getTracks().forEach((t) => t.stop());
  if (r.ctx) r.ctx.close().catch(() => {});
  if (rep.rec === r) rep.rec = null;
  $("ans-meter").hidden = true;
}

/* Record one sentence; ends by itself after a pause. Resolves with the audio, or
   null when nothing was said or the step was left. */
async function repairRecord(sentence, gen) {
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch (e) {
    toast("拿不到麦克风权限：" + e.message, 4000);
    return null;
  }
  if (gen !== rep.gen || !rep.active) { stream.getTracks().forEach((t) => t.stop()); return null; }
  return new Promise((resolve) => {
    const r = { stream, chunks: [], spoke: false, heard: false };
    rep.rec = r;
    fx.recStart();
    r.recorder = new MediaRecorder(stream);
    r.recorder.ondataavailable = (e) => { if (e.data.size) r.chunks.push(e.data); };
    r.recorder.onstop = () => {
      // a short sentence can end before the detector is sure: any sound heard counts
      resolve((r.spoke || r.heard) && r.chunks.length ? new Blob(r.chunks, { type: r.recorder.mimeType || "audio/webm" }) : null);
    };
    r.stop = () => closeRepairRec(r);
    r.recorder.start();
    repairButtons("读完了 <kbd>⏎</kbd>");
    $("ans-meter").hidden = false;
    let ctx;
    try { ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch { return; }
    r.ctx = ctx;
    const an = ctx.createAnalyser();
    an.fftSize = 1024;
    ctx.createMediaStreamSource(stream).connect(an);
    const words = tokens(sentence).length;
    const vad = createVad({ expectedMs: Math.max(2500, words * REPAIR.msPerWord), noSpeechMs: 10000, maxMs: 40000 });
    const buf = new Float32Array(an.fftSize);
    const tick = () => {
      if (rep.rec !== r) return;
      an.getFloatTimeDomainData(buf);
      let sum = 0;
      for (let k = 0; k < buf.length; k++) sum += buf[k] * buf[k];
      const rms = Math.sqrt(sum / buf.length);
      const v = vad.step(rms, performance.now());
      if (v.spoke) r.spoke = true;
      if (v.loud) r.heard = true;
      $("ans-level").style.width = `${Math.min(100, rms * 600)}%`;
      $("ans-clock").textContent = r.spoke ? "在听…" : "等你开口…";
      if (v.action === "stop" || v.action === "nospeech") { closeRepairRec(r); return; }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

if (typeof document !== "undefined") {
  document.addEventListener("DOMContentLoaded", () => {
    $("ans-repair").addEventListener("click", (e) => {
      const b = e.target.closest("[data-say]");
      if (b) speak(b.dataset.say, "sentence");
    });
  });
}
