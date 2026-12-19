"""Speech to text with OpenAI or Azure, used to score recordings and to read answers.

The browser's own recogniser is still used while recording (to tell when a
sentence is finished), but it misses single short words and does not know
model names. The recording is sent here for the text that is scored.

Only the sentence's technical terms go into the prompt, never the sentence
itself, so the model is helped to spell DeepFM or MMoE but not nudged into
"hearing" words that were not said.
"""

import base64
import json
import re
import uuid

from tts import TTSError, _post, _with_retries

TERM = re.compile(r"[A-Za-z0-9]+(?:['’\-][A-Za-z0-9]+)*")


class STTError(Exception):
    pass


def technical_terms(text):
    """DeepFM, MMoE, XGBoost, CTR, GPT-4: inner capitals, all capitals or digits."""
    seen = []
    for w in TERM.findall(text):
        if (re.search(r"[A-Z].*[A-Z]", w) or re.search(r"\d", w)) and w not in seen:
            seen.append(w)
    return seen


def prompt_for(text):
    """Only the technical terms, or nothing. A general sentence here was
    copied back as the transcript of short or unclear recordings (a known
    habit of these models), which scored single words 0."""
    terms = technical_terms(text)
    return ", ".join(terms) if terms else ""


def _plain(s):
    return re.sub(r"[^a-z0-9]+", " ", s.lower()).strip()


def is_echo(text, prompt):
    """The model gave back the prompt instead of what was said."""
    return bool(prompt) and _plain(text) == _plain(prompt) and len(prompt.split(",")) > 1


def _multipart(fields, file_field, filename, mime, blob):
    boundary = "----dicta" + uuid.uuid4().hex
    parts = []
    for name, value in fields.items():
        parts.append(f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n".encode())
    parts.append(
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"{file_field}\"; filename=\"{filename}\"\r\n"
        f"Content-Type: {mime}\r\n\r\n".encode() + blob + b"\r\n"
    )
    parts.append(f"--{boundary}--\r\n".encode())
    return b"".join(parts), f"multipart/form-data; boundary={boundary}"


def openai_transcribe(blob, mime, filename, key, model, prompt, timeout=30):
    fields = {"model": model, "language": "en", "response_format": "json"}
    if prompt:
        fields["prompt"] = prompt
    body, ctype = _multipart(fields, "file", filename, mime, blob)
    try:
        raw = _with_retries(lambda: _post(
            "https://api.openai.com/v1/audio/transcriptions", body,
            {"Authorization": f"Bearer {key}", "Content-Type": ctype}, timeout=timeout,
        ))
    except TTSError as exc:
        raise STTError(str(exc)) from exc
    return (json.loads(raw).get("text") or "").strip()


AZURE_SHORT_MAX_BYTES = 16000 * 2 * 55     # the short-audio API takes up to 60 s; 16 kHz 16-bit mono WAV
AZURE_FAST_VERSION = "2024-11-15"


def _azure_error(exc):
    return STTError(str(exc))


def azure_short(blob, region, key, timeout=30):
    """A short 16 kHz WAV (the pieces sent while speaking) through Azure's short-audio REST API:
    one round trip, about a second."""
    url = (f"https://{region}.stt.speech.microsoft.com/speech/recognition/conversation/cognitiveservices/v1"
           "?language=en-US&format=simple&profanity=raw")
    try:
        raw = _with_retries(lambda: _post(url, blob, {
            "Ocp-Apim-Subscription-Key": key, "Accept": "application/json",
            "Content-Type": "audio/wav; codecs=audio/pcm; samplerate=16000"}, timeout=timeout))
    except TTSError as exc:
        raise _azure_error(exc) from exc
    body = json.loads(raw)
    status = body.get("RecognitionStatus")
    if status == "Success":
        return (body.get("DisplayText") or "").strip()
    if status in ("NoMatch", "InitialSilenceTimeout", "BabbleTimeout"):
        return ""
    raise STTError(f"Azure recognition status {status}")


AZURE_PA_MAX_BYTES = 16000 * 2 * 30     # pronunciation assessment takes at most 30 s of audio


def azure_pronunciation(blob, region, key, reference, timeout=30):
    """Azure pronunciation assessment of a short 16 kHz WAV against `reference`, through the
    same short-audio REST API as azure_short plus the Pronunciation-Assessment header.
    Returns NBest[0] (scores and per-word ErrorType / AccuracyScore), or None when Azure
    heard no speech. Prosody is asked for; if the service turns the parameters down,
    once more with the basic ones."""
    url = (f"https://{region}.stt.speech.microsoft.com/speech/recognition/conversation/cognitiveservices/v1"
           "?language=en-US&format=detailed&profanity=raw")

    def send(full):
        params = {"ReferenceText": reference, "GradingSystem": "HundredMark", "Granularity": "Phoneme",
                  "Dimension": "Comprehensive", "EnableMiscue": "True"}
        if full:
            params["EnableProsodyAssessment"] = "True"
        header = base64.b64encode(json.dumps(params).encode("utf-8")).decode("ascii")
        return _with_retries(lambda: _post(url, blob, {
            "Ocp-Apim-Subscription-Key": key, "Accept": "application/json",
            "Content-Type": "audio/wav; codecs=audio/pcm; samplerate=16000",
            "Pronunciation-Assessment": header}, timeout=timeout))

    try:
        try:
            raw = send(True)
        except TTSError as exc:
            if exc.status != 400:
                raise
            raw = send(False)
    except TTSError as exc:
        raise _azure_error(exc) from exc
    body = json.loads(raw)
    status = body.get("RecognitionStatus")
    if status in ("NoMatch", "InitialSilenceTimeout", "BabbleTimeout"):
        return None
    if status != "Success":
        raise STTError(f"Azure recognition status {status}")
    best = body.get("NBest") or []
    return best[0] if best else None


def azure_fast(blob, mime, filename, region, key, phrases=(), timeout=90):
    """Any recording (webm, ogg, mp4, wav), any length, through Azure's fast transcription API.
    The phrase list helps with technical terms; if the service turns it down, once more without."""
    url = (f"https://{region}.api.cognitive.microsoft.com/speechtotext/transcriptions:transcribe"
           f"?api-version={AZURE_FAST_VERSION}")

    def send(with_phrases):
        definition = {"locales": ["en-US"], "profanityFilterMode": "None"}
        if with_phrases:
            definition["phraseList"] = {"phrases": list(phrases)}
        body, ctype = _multipart({"definition": json.dumps(definition)}, "audio", filename, mime, blob)
        return _with_retries(lambda: _post(url, body, {"Ocp-Apim-Subscription-Key": key, "Content-Type": ctype},
                                           timeout=timeout))

    try:
        try:
            raw = send(bool(phrases))
        except TTSError as exc:
            if not phrases or exc.status != 400:
                raise
            raw = send(False)
    except TTSError as exc:
        raise _azure_error(exc) from exc
    body = json.loads(raw)
    combined = body.get("combinedPhrases") or []
    return " ".join((c.get("text") or "").strip() for c in combined).strip()


class Transcriber:
    """OpenAI or Azure, as STT_PROVIDER says ("auto": OpenAI when its key is set, else Azure).
    `call` replaces the OpenAI call in tests; `azure` the pair of Azure calls."""

    def __init__(self, config, call=openai_transcribe, azure=None):
        self.config = config
        self.call = call
        self.azure = azure or {"short": azure_short, "fast": azure_fast}

    @property
    def provider(self):
        c = self.config
        p = (c.STT_PROVIDER or "auto").lower()
        azure_ok = bool(c.AZURE_SPEECH_KEY and c.AZURE_SPEECH_REGION)
        if p == "openai":
            return "openai" if c.OPENAI_API_KEY else None
        if p == "azure":
            return "azure" if azure_ok else None
        if p == "auto":
            return "openai" if c.OPENAI_API_KEY else ("azure" if azure_ok else None)
        return None

    @property
    def enabled(self):
        return self.provider is not None

    def transcribe(self, blob, mime, filename, reference, timeout=30):
        if self.provider == "azure":
            return self._azure(blob, mime, filename, reference, timeout)
        prompt = prompt_for(reference)
        extra = {"timeout": timeout} if timeout != 30 else {}   # long answers take longer
        text = self.call(blob, mime, filename, self.config.OPENAI_API_KEY,
                         self.config.OPENAI_STT_MODEL, prompt, **extra)
        return "" if is_echo(text, prompt) else text

    def _azure(self, blob, mime, filename, reference, timeout):
        c = self.config
        if mime in ("audio/wav", "audio/x-wav") and len(blob) <= AZURE_SHORT_MAX_BYTES:
            try:
                return self.azure["short"](blob, c.AZURE_SPEECH_REGION, c.AZURE_SPEECH_KEY, timeout=min(timeout, 30))
            except STTError:
                pass                     # the fast API takes the same audio
        return self.azure["fast"](blob, mime, filename, c.AZURE_SPEECH_REGION, c.AZURE_SPEECH_KEY,
                                  technical_terms(reference)[:50], timeout=max(timeout, 60))
