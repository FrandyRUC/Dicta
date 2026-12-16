"""Speech to text with OpenAI, used to score recordings.

The browser's own recogniser is still used while recording (to tell when a
sentence is finished), but it misses single short words and does not know
model names. The recording is sent here for the text that is scored.

Only the sentence's technical terms go into the prompt, never the sentence
itself, so the model is helped to spell DeepFM or MMoE but not nudged into
"hearing" words that were not said.
"""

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


class Transcriber:
    def __init__(self, config, call=openai_transcribe):
        self.config = config
        self.call = call

    @property
    def enabled(self):
        return bool(self.config.OPENAI_API_KEY) and self.config.STT_PROVIDER in ("auto", "openai")

    def transcribe(self, blob, mime, filename, reference, timeout=30):
        prompt = prompt_for(reference)
        extra = {"timeout": timeout} if timeout != 30 else {}   # long answers take longer
        text = self.call(blob, mime, filename, self.config.OPENAI_API_KEY,
                         self.config.OPENAI_STT_MODEL, prompt, **extra)
        return "" if is_echo(text, prompt) else text
