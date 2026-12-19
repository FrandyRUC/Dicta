"use strict";

/* ---------- self-check ----------
   Tests each link from the model reading to the score on its own, so a problem
   ("no sound", "always 0") points at one place instead of being guessed from
   screenshots. Uses app.js's own functions (speak, fetchClip, transcribe, ...),
   so what passes here is what practice uses. The result also goes to the
   server log. */

const CHECKS = [
  ["config", "服务器配置"],
  ["tts", "生成标准音"],
  ["play", "播放标准音"],
  ["voice", "浏览器备用语音"],
  ["mic", "麦克风"],
  ["stt", "语音识别"],
  ["azure", "Azure 发音评估"],
  ["cache", "单词音频缓存"],
];
const CHECK_ICONS = { wait: "○", run: "…", ok: "✓", warn: "!", fail: "✗", skip: "–" };

const check = { running: false, results: {}, bad: [] };

function checkRow(key, status, detail, extra = "") {
  const li = document.querySelector(`#checks li[data-key="${key}"]`);
  if (!li) return;
  li.className = "check-row " + status;
  li.querySelector(".check-icon").textContent = CHECK_ICONS[status];
  li.querySelector(".check-detail").innerHTML = detail + extra;
  if (status !== "run" && status !== "wait") {
    const text = li.querySelector(".check-detail").innerText.replace(/\s*\n\s*/g, "; ").trim();
    check.results[key] = { status, text };
  }
}

function renderCheckList() {
  $("checks").innerHTML = CHECKS.map(([key, title]) =>
    `<li class="check-row wait" data-key="${key}"><span class="check-icon">○</span>` +
    `<div><div class="check-title">${title}</div><div class="check-detail"></div></div></li>`).join("");
}

/* Ask a yes / no question inside a row; resolves true for yes. */
function askInRow(key, question, yes = "听到了", no = "没听到") {
  return new Promise((resolve) => {
    const li = document.querySelector(`#checks li[data-key="${key}"] .check-detail`);
    const box = document.createElement("div");
    box.className = "check-ask";
    box.innerHTML = `<span>${question}</span> <button class="btn small" data-a="1">${yes}</button> <button class="btn small" data-a="0">${no}</button>`;
    box.addEventListener("click", (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      box.remove();
      resolve(b.dataset.a === "1");
    });
    li.appendChild(box);
  });
}

function seconds(x) { return `${x.toFixed(1)} 秒`; }

function describeClip(info) {
  if (!info) return "这个浏览器解不开音频，没法检查音量";
  return `${seconds(info.duration)}，音量 ${Math.round(info.loudest * 100)}%`;
}

async function checkConfig(info) {
  const t = info.tts;
  const tts = !t.provider ? "没配置自然语音（只能用浏览器的声音）"
    : t.provider === "openai" ? `OpenAI：句子 ${t.model}，单词 ${t.word_model}，声音 ${t.voice}`
    : `Azure：${t.voice}`;
  const sttName = { openai: "OpenAI", azure: "Azure" }[info.stt.provider] || "";
  const stt = info.stt.provider ? `${sttName} ${info.stt.model}` : "浏览器自带识别";
  const judgeLine = info.judge && info.judge.provider
    ? `${info.judge.provider === "anthropic" ? "Claude" : "OpenAI"} ${info.judge.model}` : "没配置（答题不会被判断，只算练过）";
  const az = info.azure.enabled ? `已配置（${info.azure.region}）` : "没配置";
  const voices = "speechSynthesis" in window ? speechSynthesis.getVoices().filter((v) => v.lang.startsWith("en")).length : 0;
  const lines = [`标准音：${tts}`, `识别：${stt}`, `判断：${judgeLine}`, `Azure 发音评估：${az}`, `浏览器的英文声音：${voices} 个`];
  checkRow("config", t.provider ? "ok" : "warn", lines.map(escapeHtml).join("<br>"));
}

async function checkTts(info) {
  if (!info.tts.provider) { checkRow("tts", "skip", "没配置自然语音，跳过"); return; }
  const out = [];
  let worst = "ok";
  for (const [text, label, model] of [
    [info.sample.word, "单词", info.tts.word_model],
    [info.sample.sentence, "句子", info.tts.model],
  ]) {
    if (!text) continue;
    checkRow("tts", "run", `正在现场生成${label}…`);
    const r = await fetch("/api/selfcheck/tts", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }),
    });
    if (!r.ok) {
      const msg = (await r.json().catch(() => ({}))).error || `HTTP ${r.status}`;
      out.push(`✗ ${label}「${escapeHtml(text)}」没生成出来：${escapeHtml(msg)}`);
      worst = "fail";
      continue;
    }
    const madeBy = r.headers.get("X-Made-By") || "";
    const took = Number(r.headers.get("X-Took-Ms") || 0) / 1000;
    const clip = await analyzeClip(await r.blob());
    const problem = clipProblem(clip);
    let line = `${label}「${escapeHtml(text)}」：${describeClip(clip)}，${escapeHtml(madeBy)} 生成，用了 ${seconds(took)}`;
    if (problem) { line = `✗ ${line}。${problem}`; worst = "fail"; }
    if (model && madeBy && info.tts.provider === "openai" && madeBy !== model) {
      line += `<br>　⚠ 单词没用上 ${escapeHtml(model)}，退到了 ${escapeHtml(madeBy)}。` +
        "通常是声音名只有新模型支持；这个模型读单个词偶尔会出没声音的片段。";
      if (worst === "ok") worst = "warn";
    }
    out.push(line);
  }
  checkRow("tts", worst, out.join("<br>"));
}

async function checkPlay(info) {
  if (!info.tts.provider) { checkRow("play", "skip", "没配置自然语音，跳过"); return; }
  const lines = [];
  let worst = "ok";
  for (const [text, kind, label] of [[info.sample.word, "word", "单词"], [info.sample.sentence, "sentence", "句子"]]) {
    if (!text) continue;
    checkRow("play", "run", `正在播放${label}…`);
    clipOk.delete(text);                       // check the clip again, as on first play
    clipBad.delete(text);
    const how = await speak(text, kind);
    const ls = state.lastSpeech || {};
    if (how === "ended" && ls.via === "server") lines.push(`${label}：用自然语音播完了`);
    else if (how === "ended") { lines.push(`${label}：自然语音没播出来（${escapeHtml(ls.why || "原因不明")}），改用了浏览器的声音`); worst = "warn"; }
    else if (how === "failed") { lines.push(`✗ ${label}：没播出来（${escapeHtml(ls.why || "原因不明")}）`); worst = "fail"; }
    else { lines.push(`${label}：被打断了`); worst = worst === "ok" ? "warn" : worst; }
  }
  checkRow("play", "run", lines.join("<br>"));
  if (worst === "fail") { checkRow("play", "fail", lines.join("<br>")); return; }
  const heard = await askInRow("play", "刚才两段都听到声音了吗？");
  if (!heard) {
    lines.push("✗ 播放器说播完了，音频本身也有声音，但你没听到：问题在电脑的声音输出。检查音量、静音、输出设备（蓝牙耳机）。");
    worst = "fail";
  }
  checkRow("play", worst, lines.join("<br>"));
}

async function checkVoice(info) {
  if (!("speechSynthesis" in window)) { checkRow("voice", "fail", "这个浏览器不支持朗读"); return; }
  const word = info.sample.word || "estimate";
  checkRow("voice", "run", "正在用浏览器的声音读一个词…");
  const how = await speak(word, "word", { browser: true });
  const ls = state.lastSpeech || {};
  const name = state.voice ? state.voice.name : "默认声音";
  if (how === "failed") { checkRow("voice", "fail", `没读出来（${escapeHtml(ls.why || "原因不明")}）。自然语音出问题时就没有备用了。`); return; }
  if (how !== "ended") { checkRow("voice", "warn", "被打断了，再检查一次"); return; }
  checkRow("voice", "run", `读完了（${escapeHtml(name)}）`);
  const heard = await askInRow("voice", "听到了吗？");
  checkRow("voice", heard ? "ok" : "fail", heard
    ? `能用（${escapeHtml(name)}）。自然语音出问题时会用它代读。`
    : "浏览器说读完了，但你没听到。检查电脑的声音输出；在 Chrome 里有时重开浏览器能恢复。");
}

/* Record the sample sentence once; used by the microphone, recognition and Azure checks. */
async function recordSample(sentence) {
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  } catch (e) {
    return { error: e.name === "NotAllowedError" ? "浏览器没给麦克风权限" : `打不开麦克风（${e.name}）` };
  }
  const device = (stream.getAudioTracks()[0] || {}).label || "";
  const box = $("check-say");
  box.hidden = false;
  $("check-sentence").textContent = sentence;
  $("check-say-hint").textContent = "准备中…";
  $("check-level-bar").style.width = "0";

  // the browser's recogniser listens at the same time
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let browserText = "", recogDone = Promise.resolve();
  let recog = null;
  if (SR) {
    recog = new SR();
    recog.lang = "en-US";
    recog.continuous = true;
    recog.interimResults = false;
    recog.onresult = (e) => {
      browserText = [...e.results].map((r) => r[0].transcript).join(" ");
    };
    recogDone = new Promise((resolve) => { recog.onend = resolve; recog.onerror = resolve; });
    try { recog.start(); } catch { recog = null; recogDone = Promise.resolve(); }
  }

  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const src = ctx.createMediaStreamSource(stream);
  const an = ctx.createAnalyser();
  an.fftSize = 2048;
  src.connect(an);
  const buf = new Float32Array(an.fftSize);
  const recorder = new MediaRecorder(stream);
  const chunks = [];
  recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  const stopped = new Promise((resolve) => { recorder.onstop = resolve; });
  recorder.start();
  tone(880, 0, 0.12);
  $("check-say-hint").textContent = "请读上面这句话，读完停一下会自动结束";

  const vad = createVad({ silenceMs: 1500, earlySilenceMs: 2500, expectedMs: expectedSpeakingMs(sentence), noSpeechMs: 8000, maxMs: 15000 });
  let peak = 0, spoke = false;
  await new Promise((resolve) => {
    $("btn-check-done").onclick = resolve;
    const tick = () => {
      an.getFloatTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) sum += v * v;
      const rms = Math.sqrt(sum / buf.length);
      peak = Math.max(peak, rms);
      $("check-level-bar").style.width = Math.min(100, rms * 600) + "%";
      const v = vad.step(rms, performance.now());
      spoke = v.spoke;
      if (v.action) { resolve(); return; }
      if (recorder.state === "recording") requestAnimationFrame(tick);
    };
    tick();
  });
  recorder.stop();
  if (recog) try { recog.stop(); } catch { /* ignore */ }
  await stopped;
  stream.getTracks().forEach((t) => t.stop());
  ctx.close();
  await Promise.race([recogDone, sleep(2500)]);
  box.hidden = true;
  const blob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
  return { blob, peak, spoke, device, browserText, browserRecog: !!SR };
}

function wordsCaught(sentence, text) {
  const m = matchSentence(sentence, text || "");
  return { said: m.said.size, n: m.n };
}

async function checkMicAndStt(info) {
  const sentence = info.sample.sentence;
  if (!sentence) { checkRow("mic", "skip", "题库是空的"); checkRow("stt", "skip", ""); return null; }
  checkRow("mic", "run", "请看下面，读一句话");
  const rec = await recordSample(sentence);
  if (rec.error) {
    checkRow("mic", "fail", escapeHtml(rec.error));
    checkRow("stt", "skip", "没有录音，跳过");
    return null;
  }
  const dev = rec.device ? `（${escapeHtml(rec.device)}）` : "";
  if (rec.peak < 0.005) checkRow("mic", "fail", `几乎没收到声音${dev}。检查选的麦克风对不对、有没有静音。`);
  else if (!rec.spoke) checkRow("mic", "warn", `收到了一点声音，但不像说话${dev}，最大音量 ${Math.round(rec.peak * 100)}%。离麦克风近一点再试。`);
  else checkRow("mic", "ok", `收得到声音${dev}，最大音量 ${Math.round(rec.peak * 100)}%`);

  checkRow("stt", "run", "识别中…");
  const sttName = { openai: "OpenAI", azure: "Azure" }[info.stt.provider] || "";
  const lines = [];
  let worst = "ok";
  const showHeard = (t) => (state.showHeard && t ? `：${escapeHtml(t)}` : "");
  if (info.stt.provider) {
    const text = await transcribe(rec.blob, sentence);
    if (text === null) { lines.push(`✗ ${sttName} 识别失败（看服务器日志里的 transcription failed）`); worst = "fail"; }
    else {
      const w = wordsCaught(sentence, text);
      lines.push(`${sttName} 听出了 ${w.said}/${w.n} 个词${showHeard(text)}`);
      if (w.said < 0.7 * w.n) worst = "warn";
    }
  }
  if (rec.browserRecog) {
    const w = wordsCaught(sentence, rec.browserText);
    lines.push(`浏览器识别听出了 ${w.said}/${w.n} 个词${showHeard(rec.browserText)}`);
    if (!info.stt.provider && w.said < 0.7 * w.n) worst = "warn";
  } else if (!info.stt.provider) {
    lines.push("✗ 没有配置服务器识别，浏览器也不支持语音识别：没法打分");
    worst = "fail";
  }
  if (worst === "warn") lines.push("听出的词偏少：可能这次没读完整，也可能是录音质量问题，再测一次看看。");
  checkRow("stt", worst, lines.join("<br>"));
  return rec;
}

async function checkAzure(info, rec) {
  if (!info.azure.enabled) { checkRow("azure", "skip", "没配置（可选）。配置方法见 README。"); return; }
  try {
    await getToken();
  } catch (e) {
    checkRow("azure", "fail", `拿不到 Azure 的令牌：${escapeHtml(e.message)}。检查 AZURE_SPEECH_KEY 和 AZURE_SPEECH_REGION。`);
    return;
  }
  if (!window.SpeechSDK) { checkRow("azure", "fail", "密钥有效，但 Azure Speech SDK 没加载上（网络？）"); return; }
  if (!rec || !rec.blob) { checkRow("azure", "warn", "密钥有效；没有录音，没测评分"); return; }
  checkRow("azure", "run", "评分中…");
  try {
    const r = await assessAzure(rec.blob, { example: info.sample.sentence, isWord: false });
    if (r.noSpeech) checkRow("azure", "warn", "密钥有效，但这段录音没识别出语音");
    else checkRow("azure", "ok", `能用，这次 ${r.score} 分（准确 ${r.accuracy}，流利 ${r.fluency}，完整 ${r.completeness}${r.prosody != null ? `，语调 ${r.prosody}` : ""}）`);
  } catch (e) {
    checkRow("azure", "fail", `评分失败：${escapeHtml(e.message)}`);
  }
}

async function checkCache(info) {
  if (!info.tts.provider) { checkRow("cache", "skip", "没配置自然语音，跳过"); return; }
  const { words } = await api("/api/selfcheck/cache");
  if (!words.length) { checkRow("cache", "ok", "还没有生成过单词音频"); return; }
  const bad = [];
  let done = 0, undecodable = 0;
  const queue = words.map((w) => w.text);
  const worker = async () => {
    while (queue.length) {
      const text = queue.shift();
      try {
        const c = await fetchClip(text);
        if (!c.info) undecodable++;
        if (c.problem) bad.push({ text, problem: c.problem });
        else clipOk.add(text);
      } catch (e) {
        bad.push({ text, problem: e.message });
      }
      done++;
      if (done % 5 === 0 || done === words.length) checkRow("cache", "run", `已检查 ${done}/${words.length} 个单词…`);
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  check.bad = bad;
  if (undecodable === words.length) { checkRow("cache", "warn", "这个浏览器解不开音频，没法检查"); return; }
  if (!bad.length) { checkRow("cache", "ok", `${words.length} 个单词音频都有声音，长度正常`); return; }
  const list = bad.slice(0, 30).map((b) => `${escapeHtml(b.text)}（${escapeHtml(b.problem)}）`).join("、");
  checkRow("cache", "fail",
    `${words.length} 个里有 ${bad.length} 个有问题：${list}${bad.length > 30 ? " 等" : ""}`,
    `<div class="check-ask"><button class="btn small" id="btn-fix-cache">删掉这 ${bad.length} 个，重新生成</button></div>`);
  $("btn-fix-cache").addEventListener("click", fixCache);
}

async function fixCache() {
  const bad = check.bad;
  let fixed = 0;
  const still = [];
  for (const [i, b] of bad.entries()) {
    checkRow("cache", "run", `正在重新生成 ${i + 1}/${bad.length}：${escapeHtml(b.text)}`);
    await dropClip(b.text);
    clipBad.delete(b.text);
    try {
      const c = await goodClip(b.text);
      if (c.problem) still.push(b.text); else fixed++;
    } catch {
      still.push(b.text);
    }
  }
  check.bad = [];
  checkRow("cache", still.length ? "warn" : "ok", still.length
    ? `修好了 ${fixed} 个；${still.map(escapeHtml).join("、")} 重新生成后还是不对，练习时会用浏览器的声音读`
    : `${fixed} 个都重新生成好了`);
}

async function runSelfCheck() {
  if (check.running) return;
  check.running = true;
  check.results = {};
  const btn = $("btn-check");
  btn.disabled = true;
  btn.textContent = "检查中…";
  $("check-summary").textContent = "";
  renderCheckList();
  stopSpeech();
  let info = null;
  try {
    info = await api("/api/selfcheck");
    await checkConfig(info);
  } catch (e) {
    checkRow("config", "fail", `连不上服务器：${escapeHtml(e.message)}`);
  }
  if (info) {
    const steps = [
      ["tts", () => checkTts(info)],
      ["play", () => checkPlay(info)],
      ["voice", () => checkVoice(info)],
      ["stt", async () => { check.rec = await checkMicAndStt(info); }],
      ["azure", () => checkAzure(info, check.rec)],
      ["cache", () => checkCache(info)],
    ];
    for (const [key, fn] of steps) {
      if (state.view !== "check") break;       // left the page
      try { await fn(); } catch (e) { checkRow(key, "fail", `检查本身出错：${escapeHtml(e.message)}`); }
    }
  }
  const rs = Object.entries(check.results);
  const fails = rs.filter(([, r]) => r.status === "fail").length;
  const warns = rs.filter(([, r]) => r.status === "warn").length;
  $("check-summary").textContent = fails ? `有 ${fails} 项不正常，看标 ✗ 的那几行。`
    : warns ? `能用，有 ${warns} 项可以留意一下。` : "全部正常。";
  reportClient("selfcheck", "", rs.map(([k, r]) => `${k}=${r.status}: ${r.text}`).join(" | "));
  check.rec = null;
  check.running = false;
  btn.disabled = false;
  btn.textContent = "再检查一次";
}

function wireSelfCheck() {
  renderCheckList();
  $("btn-check").addEventListener("click", runSelfCheck);
}

document.addEventListener("DOMContentLoaded", wireSelfCheck);
