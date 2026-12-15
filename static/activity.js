"use strict";

/* ---------- time in use ----------
   The page tells the server, in heartbeats, when it was last in use; the
   server adds up the gaps between heartbeats, leaving out gaps longer than
   USAGE_IDLE_SECONDS (see Store.usage). In use means the page is in front and
   any of these happened:
   - input: mouse, keys, touch, scrolling;
   - the app at work: a model reading playing, a recording running.
   The second matters: in the automatic loop you listen and speak for minutes
   without touching anything, and that is exactly the practice to count.

   A beat goes out at the first sign of use after a quiet spell, then at most
   every BEAT_MS while use goes on, and once more when the page is hidden or
   closed. Each beat says how long ago the last activity was, so the server
   records the activity itself, not the moment the beat was sent.
   Time spent speaking (from the start of the voice to its end in each
   recording) rides along with the beats. */

const BEAT_MS = 15000;
const activity = { lastActive: 0, lastBeat: 0, pending: false, speechMs: 0, timer: null };

function pageInFront() {
  return document.visibilityState === "visible";
}

function markActive() {
  if (!pageInFront()) return;
  const now = Date.now();
  activity.lastActive = now;
  activity.pending = true;
  const since = now - activity.lastBeat;
  if (since >= BEAT_MS) sendBeat();
  else if (!activity.timer) activity.timer = setTimeout(sendBeat, BEAT_MS - since);
}

/* The app itself is busy: a reading playing or a recording running. */
function appBusy() {
  if (typeof state === "undefined") return false;
  if (state.recording) return true;
  if (state.audio && !state.audio.paused) return true;
  return "speechSynthesis" in window && speechSynthesis.speaking && !speechSynthesis.paused;
}

function sendBeat(onLeave = false) {
  clearTimeout(activity.timer);
  activity.timer = null;
  if (!activity.pending && !activity.speechMs) return Promise.resolve();
  const speech = activity.speechMs;
  const body = JSON.stringify({ ago_ms: Math.max(0, Date.now() - activity.lastActive), speech_ms: speech });
  activity.speechMs = 0;
  activity.pending = false;
  activity.lastBeat = Date.now();
  if (onLeave && navigator.sendBeacon) {
    navigator.sendBeacon("/api/activity", new Blob([body], { type: "application/json" }));
    return Promise.resolve();
  }
  return fetch("/api/activity", { method: "POST", headers: { "Content-Type": "application/json" }, body })
    .then((r) => { if (!r.ok) throw new Error(r.status); })
    .catch(() => { activity.speechMs += speech; });   // keep the speaking time for the next beat
}

/* Send what has not been sent, before showing today's figures. */
function flushActivity() {
  return sendBeat();
}

/* A recording ended with `ms` of speech in it. */
function addSpeech(ms) {
  if (!(ms > 0)) return;
  activity.speechMs += Math.round(ms);
  markActive();
}

/* "14 分钟"; under a minute in seconds. */
function fmtDuration(s) {
  s = Math.round(s || 0);
  if (s < 60) return `${s} 秒`;
  return `${Math.round(s / 60)} 分钟`;
}

function wireActivity() {
  for (const ev of ["pointermove", "pointerdown", "keydown", "wheel", "touchstart", "scroll"]) {
    window.addEventListener(ev, markActive, { passive: true, capture: true });
  }
  setInterval(() => { if (pageInFront() && appBusy()) markActive(); }, 5000);
  document.addEventListener("visibilitychange", () => { if (!pageInFront()) sendBeat(true); });
  window.addEventListener("pagehide", () => sendBeat(true));
}

wireActivity();
