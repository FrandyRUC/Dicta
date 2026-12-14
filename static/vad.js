"use strict";

/* Decides when a recording is finished, from the microphone level alone.

   Kept free of the DOM so it can be tested with made-up level traces
   (tests/vad_test.js). One detector per recording; call step() on every
   animation frame with the current RMS level and a timestamp in ms.

   - The background level is tracked as a running minimum: it falls at once
     to a quieter level and rises only slowly, so speech at the start of the
     recording (or the start beep leaking into the mic) cannot be mistaken
     for background noise.
   - The first 250 ms are ignored, which covers the start beep.
   - Speech must add up to 300 ms before it counts, so a click or a cough
     does not start the silence timer.
   - A pause that begins before most of the expected speaking time has
     passed has to be much longer before the recording stops: a pause in the middle of a
     sentence is usually thinking, not the end. */
function createVad(opts = {}) {
  const o = {
    silenceMs: 2000,     // pause that ends a recording once the sentence is mostly said
    earlySilenceMs: 4000,// pause that ends it before that
    expectedMs: 4000,    // rough time to say the sentence
    noSpeechMs: 7000,    // give up if nothing was said by then
    maxMs: 30000,
    ignoreMs: 250,
    ...opts,
  };
  let t0 = null, last = null;
  let floor = 0.006, smooth = 0;
  let voicedMs = 0, spoke = false, lastVoice = 0;

  function threshold() {
    return Math.min(0.06, Math.max(0.01, floor * 3));
  }

  function step(rms, now) {
    if (t0 === null) { t0 = now; last = now; lastVoice = now; }
    const dt = Math.min(100, now - last);
    last = now;
    const elapsed = now - t0;
    smooth = smooth ? 0.6 * smooth + 0.4 * rms : rms;
    if (elapsed < o.ignoreMs) return { action: null, elapsed, spoke, loud: false, threshold: threshold(), stopsIn: null };

    // background: falls fast, rises about 10 % a second, never above 0.03
    if (smooth < floor) floor = 0.5 * floor + 0.5 * smooth;
    else floor = Math.min(0.03, floor * (1 + 0.1 * dt / 1000));

    const loud = smooth > threshold();
    if (loud) {
      voicedMs += dt;
      if (voicedMs >= 300) spoke = true;
      lastVoice = now;
    } else if (!spoke) {
      voicedMs = Math.max(0, voicedMs - dt);
    }

    // judged by when the pause began, not by how long the recording has run
    const early = lastVoice - t0 < 0.7 * o.expectedMs;
    const wait = early ? Math.max(o.silenceMs, o.earlySilenceMs) : o.silenceMs;
    const quietFor = now - lastVoice;
    let action = null;
    if (spoke && quietFor > wait) action = "stop";
    else if (!spoke && elapsed > o.noSpeechMs) action = "nospeech";
    else if (elapsed > o.maxMs) action = "stop";
    return {
      action,
      elapsed,
      spoke,
      loud,
      threshold: threshold(),
      // a pause is under way: how long until the recording stops
      stopsIn: spoke && quietFor > 600 ? Math.max(0, wait - quietFor) : null,
    };
  }

  return { step, options: o };
}

/* Rough time to say a sentence: a careful learner's pace, about 100 words a minute. */
function expectedSpeakingMs(text) {
  const words = (text.match(/[A-Za-z0-9]+(?:['’\-][A-Za-z0-9]+)*/g) || []).length;
  return 800 + words * 600;
}

if (typeof module !== "undefined") module.exports = { createVad, expectedSpeakingMs };
