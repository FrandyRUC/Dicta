"""Natural-sounding speech for the model reading, cached on disk.

Providers:
- azure:  Azure neural voices (same Speech resource as pronunciation scoring)
- openai: OpenAI text-to-speech

Each distinct (provider, voice, text) is synthesised once and kept as an mp3.
"""

import array
import hashlib
import io
import json
import sys
import threading
import time
import urllib.error
import urllib.request
import wave
from pathlib import Path
from xml.sax.saxutils import escape


class TTSError(Exception):
    def __init__(self, message, status=None):
        super().__init__(message)
        self.status = status


RETRY_STATUS = {429, 500, 502, 503, 504}
RETRY_WAITS = (1.0, 2.5, 5.0)
# At most two requests to the speech service at once; prefetching a sentence's
# words would otherwise burst past the provider's rate limit.
_upstream = threading.BoundedSemaphore(2)
_text_locks = {}
_text_locks_guard = threading.Lock()


def _post(url, data, headers, timeout=30):
    req = urllib.request.Request(url, data=data, method="POST", headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.read()
    except urllib.error.HTTPError as exc:
        detail = exc.read()[:300].decode("utf-8", "replace")
        raise TTSError(f"HTTP {exc.code}: {detail}", status=exc.code) from exc
    except urllib.error.URLError as exc:
        raise TTSError(str(exc.reason)) from exc


def _with_retries(call):
    for attempt in range(len(RETRY_WAITS) + 1):
        try:
            with _upstream:
                return call()
        except TTSError as exc:
            if exc.status not in RETRY_STATUS or attempt == len(RETRY_WAITS):
                raise
            time.sleep(RETRY_WAITS[attempt])


def is_single_word(text):
    return " " not in text.strip()


def word_input(text):
    """A lone word read as a complete utterance ("forward" -> "forward.")."""
    word = text.strip()
    return word if word[-1:] in ".!?" else word + "."


def azure_speech(text, key, region, voice, pcm=False):
    ssml = (
        "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'>"
        f"<voice name='{escape(voice)}'>{escape(text)}</voice></speak>"
    )
    return _post(
        f"https://{region}.tts.speech.microsoft.com/cognitiveservices/v1",
        ssml.encode("utf-8"),
        {
            "Ocp-Apim-Subscription-Key": key,
            "Content-Type": "application/ssml+xml",
            "X-Microsoft-OutputFormat": (
                "raw-24khz-16bit-mono-pcm" if pcm else "audio-24khz-96kbitrate-mono-mp3"),
            "User-Agent": "dicta",
        },
    )


SENTENCE_STYLE = (
    "Speak in clear, natural North American English at a relaxed conversational pace, "
    "like a senior engineer explaining an idea in an interview."
)
WORD_STYLE = (
    "Say this single English word once, clearly and naturally, the way a dictionary "
    "pronunciation sounds: standard North American accent, normal pitch, no extra words."
)


def openai_speech(text, key, model, voice, fmt="mp3", instructions=None):
    body = {"model": model, "voice": voice, "input": text, "response_format": fmt}
    if model.startswith("gpt-"):
        body["instructions"] = instructions or SENTENCE_STYLE
    return _post(
        "https://api.openai.com/v1/audio/speech",
        json.dumps(body).encode("utf-8"),
        {"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
    )


# ---- checking single-word audio -------------------------------------------
# Models occasionally return a silent or garbled clip for a one-word input, so
# words are fetched as raw 16-bit PCM, checked for actual speech, trimmed and
# stored as WAV. Sentences stay mp3.

SAMPLE_RATE = 24000
WINDOW = SAMPLE_RATE // 100            # 10 ms
SPEECH_RMS = 300                       # window loudness that counts as speech
EDGE_RMS = 60                          # quieter sounds at the edges (an "f", a final "s") still kept
MIN_SPEECH_SECONDS = 0.12
PAD_SECONDS = 0.08


def _samples(pcm):
    a = array.array("h")
    a.frombytes(pcm[: len(pcm) - len(pcm) % 2])
    if sys.byteorder == "big":
        a.byteswap()
    return a


def _window_rms(a, start):
    chunk = a[start:start + WINDOW]
    if not chunk:
        return 0.0
    return (sum(x * x for x in chunk) / len(chunk)) ** 0.5


def speech_span(pcm):
    """(first, last) sample index of speech, or None when the clip is silent."""
    a = _samples(pcm)
    rms = [_window_rms(a, i) for i in range(0, len(a), WINDOW)]
    loud = [k for k, r in enumerate(rms) if r >= SPEECH_RMS]
    if not loud or len(loud) * WINDOW < MIN_SPEECH_SECONDS * SAMPLE_RATE:
        return None
    first, last = loud[0], loud[-1]
    # widen to the soft sounds on either side of the loud part
    while first > 0 and rms[first - 1] >= EDGE_RMS:
        first -= 1
    while last < len(rms) - 1 and rms[last + 1] >= EDGE_RMS:
        last += 1
    return first * WINDOW, min(len(a), (last + 1) * WINDOW)


def trimmed_wav(pcm, span):
    a = _samples(pcm)
    pad = int(PAD_SECONDS * SAMPLE_RATE)
    start, end = max(0, span[0] - pad), min(len(a), span[1] + pad)
    clip = a[start:end]
    if sys.byteorder == "big":
        clip.byteswap()
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SAMPLE_RATE)
        w.writeframes(clip.tobytes())
    return buf.getvalue()


class Speaker:
    def __init__(self, config):
        self.config = config
        self.provider = self._pick_provider(config)
        self.cache_dir = Path(config.AUDIO_DIR)

    @staticmethod
    def _pick_provider(c):
        wanted = (c.TTS_PROVIDER or "auto").lower()
        azure_ok = bool(c.AZURE_SPEECH_KEY and c.AZURE_SPEECH_REGION)
        openai_ok = bool(c.OPENAI_API_KEY)
        if wanted == "azure":
            return "azure" if azure_ok else None
        if wanted == "openai":
            return "openai" if openai_ok else None
        if wanted == "auto":
            return "azure" if azure_ok else ("openai" if openai_ok else None)
        return None

    @property
    def voice(self):
        if self.provider == "azure":
            return self.config.AZURE_TTS_VOICE
        if self.provider == "openai":
            return f"{self.config.OPENAI_TTS_MODEL}/{self.config.OPENAI_TTS_VOICE}"
        return None

    @property
    def version(self):
        """Changes whenever the provider, voices, models or speaking styles change."""
        c = self.config
        parts = [self.provider or "-", self.voice or "-", "word4", "s1"]
        if self.provider == "openai":
            parts.append(c.OPENAI_TTS_WORD_MODEL)
        return hashlib.sha1("|".join(parts).encode("utf-8")).hexdigest()[:8]

    def cache_path(self, text):
        # style version is part of the key so changing the speaking style regenerates audio
        word = is_single_word(text)
        style = "word4" if word else "s1"
        voice = self.voice
        if word and self.provider == "openai":
            voice = f"{self.config.OPENAI_TTS_WORD_MODEL}/{self.config.OPENAI_TTS_VOICE}"
        key = f"{self.provider}|{voice}|{style}|{text.strip()}"
        digest = hashlib.sha1(key.encode("utf-8")).hexdigest()
        return self.cache_dir / f"{digest}.{'wav' if word else 'mp3'}"

    def _word_attempts(self, text):
        """Ways to get a word, best first: (description, callable returning raw PCM)."""
        c = self.config
        if self.provider == "azure":
            say = lambda: azure_speech(text, c.AZURE_SPEECH_KEY, c.AZURE_SPEECH_REGION,
                                       c.AZURE_TTS_VOICE, pcm=True)
            return [("azure", say), ("azure retry", say)]
        key, voice = c.OPENAI_API_KEY, c.OPENAI_TTS_VOICE
        word_model = c.OPENAI_TTS_WORD_MODEL
        classic = lambda: openai_speech(word_input(text), key, word_model, voice, fmt="pcm")
        styled = lambda: openai_speech(text, key, c.OPENAI_TTS_MODEL, voice, fmt="pcm",
                                       instructions=WORD_STYLE)
        attempts = []
        if word_model and word_model != c.OPENAI_TTS_MODEL:
            attempts.append((word_model, classic))
        attempts.append((c.OPENAI_TTS_MODEL, styled))
        if word_model and word_model != c.OPENAI_TTS_MODEL:
            attempts.append((word_model + " retry", classic))
        return attempts

    def _word(self, text):
        """A checked, trimmed WAV of one word; tries the next way if a clip is silent."""
        problems = []
        for name, call in self._word_attempts(text):
            try:
                pcm = _with_retries(call)
            except TTSError as exc:
                if exc.status in (400, 404):   # e.g. voice not offered by this model
                    problems.append(f"{name}: {exc}")
                    continue
                raise
            span = speech_span(pcm)
            if span:
                return trimmed_wav(pcm, span)
            problems.append(f"{name}: no speech in the clip")
        raise TTSError("could not get a usable clip (" + "; ".join(problems) + ")")

    def _sentence(self, text):
        c = self.config
        if self.provider == "azure":
            return _with_retries(lambda: azure_speech(
                text, c.AZURE_SPEECH_KEY, c.AZURE_SPEECH_REGION, c.AZURE_TTS_VOICE))
        return _with_retries(lambda: openai_speech(
            text, c.OPENAI_API_KEY, c.OPENAI_TTS_MODEL, c.OPENAI_TTS_VOICE))

    def forget(self, text):
        """Delete the cached audio for `text` so the next request regenerates it."""
        path = self.cache_path(text)
        if path.exists():
            path.unlink()
            return True
        return False

    def audio_file(self, text):
        """Path to the audio for `text` (mp3 for phrases, checked WAV for single words), made on first use."""
        if not self.provider:
            raise TTSError("no speech provider configured")
        path = self.cache_path(text)
        if path.exists():
            return path
        # one generation per text, even when the same word is requested twice at once
        with _text_locks_guard:
            lock = _text_locks.setdefault(path.name, threading.Lock())
        with lock:
            if path.exists():
                return path
            audio = self._word(text) if is_single_word(text) else self._sentence(text)
            if not audio:
                raise TTSError("empty audio")
            path.parent.mkdir(parents=True, exist_ok=True)
            tmp = path.with_suffix(f".{threading.get_ident()}.part")
            tmp.write_bytes(audio)
            tmp.replace(path)
            return path


def main(argv=None):
    """python tts.py WORD_OR_SENTENCE [--fresh]: show (and optionally regenerate) its cached audio."""
    import argparse
    from config import Config

    ap = argparse.ArgumentParser(description=main.__doc__)
    ap.add_argument("text")
    ap.add_argument("--fresh", action="store_true", help="delete the cached clip and generate it again")
    args = ap.parse_args(argv)
    sp = Speaker(Config)
    if not sp.provider:
        print("No speech provider configured (set OPENAI_API_KEY or Azure in .env).")
        return 1
    if args.fresh and sp.forget(args.text):
        print("Deleted the old clip.")
    path = sp.audio_file(args.text)
    print(f"{path}  ({path.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
