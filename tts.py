"""Natural-sounding speech for the model reading, cached on disk.

Providers:
- azure:  Azure neural voices (same Speech resource as pronunciation scoring)
- openai: OpenAI text-to-speech

Each distinct (provider, voice, text) is synthesised once and kept as an mp3.
"""

import hashlib
import json
import urllib.error
import urllib.request
from pathlib import Path
from xml.sax.saxutils import escape


class TTSError(Exception):
    pass


def _post(url, data, headers, timeout=30):
    req = urllib.request.Request(url, data=data, method="POST", headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.read()
    except urllib.error.HTTPError as exc:
        detail = exc.read()[:300].decode("utf-8", "replace")
        raise TTSError(f"HTTP {exc.code}: {detail}") from exc
    except urllib.error.URLError as exc:
        raise TTSError(str(exc.reason)) from exc


def azure_speech(text, key, region, voice):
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
            "X-Microsoft-OutputFormat": "audio-24khz-96kbitrate-mono-mp3",
            "User-Agent": "dicta",
        },
    )


def openai_speech(text, key, model, voice):
    body = {"model": model, "voice": voice, "input": text, "response_format": "mp3"}
    if model.startswith("gpt-"):
        body["instructions"] = (
            "Speak in clear, natural North American English at a relaxed conversational pace, "
            "like a senior engineer explaining an idea in an interview."
        )
    return _post(
        "https://api.openai.com/v1/audio/speech",
        json.dumps(body).encode("utf-8"),
        {"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
    )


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

    def cache_path(self, text):
        key = f"{self.provider}|{self.voice}|{text.strip()}"
        digest = hashlib.sha1(key.encode("utf-8")).hexdigest()
        return self.cache_dir / f"{digest}.mp3"

    def audio_file(self, text):
        """Path to an mp3 of `text`, synthesising it on first use."""
        if not self.provider:
            raise TTSError("no speech provider configured")
        path = self.cache_path(text)
        if path.exists():
            return path
        c = self.config
        if self.provider == "azure":
            audio = azure_speech(text, c.AZURE_SPEECH_KEY, c.AZURE_SPEECH_REGION, c.AZURE_TTS_VOICE)
        else:
            audio = openai_speech(text, c.OPENAI_API_KEY, c.OPENAI_TTS_MODEL, c.OPENAI_TTS_VOICE)
        if not audio:
            raise TTSError("empty audio")
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".part")
        tmp.write_bytes(audio)
        tmp.replace(path)
        return path
