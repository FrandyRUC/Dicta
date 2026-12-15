const fs = require("fs");
const assert = require("assert");
const src = fs.readFileSync(require("path").join(__dirname, "../static/app.js"), "utf8");
const body = src.slice(src.indexOf("function makeResampler"), src.indexOf("/* Azure assessment that listens"));
const makeResampler = new Function(body + "; return makeResampler;")();
for (const rate of [48000, 44100, 16000]) {
  const r = makeResampler(rate);
  const total = rate * 2;                      // 2 s of a 440 Hz tone at amplitude 0.5
  let out = [], pos = 0;
  while (pos < total) {
    const n = Math.min(total - pos, 300 + Math.floor(Math.random() * 4000));
    const chunk = new Float32Array(n);
    for (let i = 0; i < n; i++) chunk[i] = 0.5 * Math.sin(2 * Math.PI * 440 * (pos + i) / rate);
    out.push(...r(chunk));
    pos += n;
  }
  const rms = Math.sqrt(out.reduce((a, v) => a + (v / 32768) ** 2, 0) / out.length);
  // the tone should still be 440 Hz: count zero crossings
  let zc = 0; for (let i = 1; i < out.length; i++) if ((out[i - 1] < 0) !== (out[i] < 0)) zc++;
  assert(Math.abs(out.length - 32000) < 20, rate + ": length " + out.length);
  assert(Math.abs(rms - 0.3536) < 0.01, rate + ": rms " + rms);
  assert(Math.abs(zc / 4 - 440) < 3, rate + ": freq " + zc / 4);
}
