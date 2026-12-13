import array
import importlib
import io
import json
import math
import wave

import pytest

import tts


class Cfg:
    TTS_PROVIDER = "auto"
    AZURE_SPEECH_KEY = "k"
    AZURE_SPEECH_REGION = "westus2"
    AZURE_TTS_VOICE = "en-US-AvaMultilingualNeural"
    OPENAI_API_KEY = ""
    OPENAI_TTS_MODEL = "gpt-4o-mini-tts"
    OPENAI_TTS_VOICE = "alloy"
    OPENAI_TTS_WORD_MODEL = "tts-1-hd"


def openai_cfg(tmp_path):
    c = Cfg(); c.AUDIO_DIR = tmp_path; c.AZURE_SPEECH_KEY = ""; c.OPENAI_API_KEY = "sk"
    return c


def pcm(seconds_silence_before=0.3, seconds_voice=0.4, seconds_silence_after=0.3, amp=8000):
    sr = tts.SAMPLE_RATE
    a = array.array("h", [0] * int(seconds_silence_before * sr))
    a.extend(int(amp * math.sin(2 * math.pi * 220 * i / sr)) for i in range(int(seconds_voice * sr)))
    a.extend([0] * int(seconds_silence_after * sr))
    return a.tobytes()


VOICED = pcm()
SILENT = pcm(0.5, 0.0, 0.5)


def is_pcm_request(data, headers):
    if headers.get("X-Microsoft-OutputFormat", "").startswith("raw-"):
        return True
    try:
        return json.loads(data).get("response_format") == "pcm"
    except ValueError:
        return False


def wav_seconds(blob):
    with wave.open(io.BytesIO(blob)) as w:
        return w.getnframes() / w.getframerate()


def test_provider_choice(tmp_path):
    c = Cfg(); c.AUDIO_DIR = tmp_path
    assert tts.Speaker(c).provider == "azure"
    c.AZURE_SPEECH_KEY = ""
    assert tts.Speaker(c).provider is None
    c.OPENAI_API_KEY = "sk"
    assert tts.Speaker(c).provider == "openai"
    c.TTS_PROVIDER = "browser"
    assert tts.Speaker(c).provider is None


def test_speech_detection():
    assert tts.speech_span(VOICED) is not None
    assert tts.speech_span(SILENT) is None
    assert tts.speech_span(b"") is None
    # a click shorter than a syllable is not speech
    assert tts.speech_span(pcm(0.2, 0.03, 0.2)) is None


def test_azure_sentence_request_and_cache(tmp_path, monkeypatch):
    calls = []

    def fake_post(url, data, headers, timeout=30):
        calls.append((url, data, headers))
        return b"ID3fake"

    monkeypatch.setattr(tts, "_post", fake_post)
    c = Cfg(); c.AUDIO_DIR = tmp_path
    sp = tts.Speaker(c)
    p1 = sp.audio_file("Trade-offs & <latency>")
    p2 = sp.audio_file("Trade-offs & <latency>")
    assert p1 == p2 and p1.suffix == ".mp3" and p1.read_bytes() == b"ID3fake"
    assert len(calls) == 1
    url, data, headers = calls[0]
    assert url == "https://westus2.tts.speech.microsoft.com/cognitiveservices/v1"
    assert b"Trade-offs &amp; &lt;latency&gt;" in data
    assert headers["X-Microsoft-OutputFormat"].endswith("mp3")


def test_soft_edges_are_kept():
    sr = tts.SAMPLE_RATE
    soft = array.array("h", [0] * int(0.3 * sr))
    soft.extend(int(200 * math.sin(2 * math.pi * 3000 * i / sr)) for i in range(int(0.1 * sr)))  # quiet "f"
    soft.extend(int(8000 * math.sin(2 * math.pi * 220 * i / sr)) for i in range(int(0.3 * sr)))   # vowel
    soft.extend([0] * int(0.3 * sr))
    first, last = tts.speech_span(soft.tobytes())
    assert first <= int(0.3 * sr) + tts.WINDOW      # the quiet onset is inside the span


def test_word_is_checked_trimmed_wav(tmp_path, monkeypatch):
    bodies = []
    monkeypatch.setattr(tts, "_post", lambda url, data, headers, timeout=30: bodies.append(json.loads(data)) or VOICED)
    sp = tts.Speaker(openai_cfg(tmp_path))
    path = sp.audio_file("forward")
    assert path.suffix == ".wav"
    blob = path.read_bytes()
    # 0.4 s of speech plus a little padding; the long silences are gone
    assert 0.45 < wav_seconds(blob) < 0.65
    (body,) = bodies
    assert body["model"] == "tts-1-hd" and body["input"] == "forward."
    assert body["response_format"] == "pcm" and "instructions" not in body


def test_silent_word_falls_back_to_other_model(tmp_path, monkeypatch):
    models = []

    def post(url, data, headers, timeout=30):
        body = json.loads(data)
        models.append(body["model"])
        if body["model"] == "tts-1-hd":
            return SILENT
        assert body["instructions"] == tts.WORD_STYLE
        return VOICED

    monkeypatch.setattr(tts, "_post", post)
    path = tts.Speaker(openai_cfg(tmp_path)).audio_file("clarify")
    assert models == ["tts-1-hd", "gpt-4o-mini-tts"]
    assert wav_seconds(path.read_bytes()) > 0.3


def test_all_silent_is_an_error_and_nothing_cached(tmp_path, monkeypatch):
    monkeypatch.setattr(tts, "_post", lambda *a, **k: SILENT)
    sp = tts.Speaker(openai_cfg(tmp_path))
    with pytest.raises(tts.TTSError, match="no speech"):
        sp.audio_file("clarify")
    assert not sp.cache_path("clarify").exists()


def test_word_model_unsupported_voice_skips_to_main(tmp_path, monkeypatch):
    models = []

    def post(url, data, headers, timeout=30):
        body = json.loads(data)
        models.append(body["model"])
        if body["model"] == "tts-1-hd":
            raise tts.TTSError("HTTP 400: voice not supported", status=400)
        return VOICED

    monkeypatch.setattr(tts, "_post", post)
    c = openai_cfg(tmp_path); c.OPENAI_TTS_VOICE = "ballad"
    tts.Speaker(c).audio_file("forward")
    assert models == ["tts-1-hd", "gpt-4o-mini-tts"]


def test_sentences_stay_mp3_with_sentence_style(tmp_path, monkeypatch):
    bodies = []
    monkeypatch.setattr(tts, "_post", lambda url, data, headers, timeout=30: bodies.append(json.loads(data)) or b"ID3")
    path = tts.Speaker(openai_cfg(tmp_path)).audio_file("We can move the discussion forward.")
    assert path.suffix == ".mp3"
    (body,) = bodies
    assert body["model"] == "gpt-4o-mini-tts" and body["response_format"] == "mp3"
    assert body["instructions"] == tts.SENTENCE_STYLE


def test_retry_on_rate_limit(tmp_path, monkeypatch):
    attempts = []

    def flaky(*a, **k):
        attempts.append(1)
        if len(attempts) < 3:
            raise tts.TTSError("HTTP 429: slow down", status=429)
        return VOICED

    monkeypatch.setattr(tts, "_post", flaky)
    monkeypatch.setattr(tts.time, "sleep", lambda s: None)
    assert tts.Speaker(openai_cfg(tmp_path)).audio_file("forward").exists()
    assert len(attempts) == 3


def test_no_retry_on_auth_error(tmp_path, monkeypatch):
    attempts = []

    def denied(*a, **k):
        attempts.append(1)
        raise tts.TTSError("HTTP 401: bad key", status=401)

    monkeypatch.setattr(tts, "_post", denied)
    with pytest.raises(tts.TTSError):
        tts.Speaker(openai_cfg(tmp_path)).audio_file("forward")
    assert len(attempts) == 1


def test_forget_regenerates(tmp_path, monkeypatch):
    n = []
    monkeypatch.setattr(tts, "_post", lambda *a, **k: n.append(1) or VOICED)
    sp = tts.Speaker(openai_cfg(tmp_path))
    sp.audio_file("forward")
    assert sp.forget("forward") is True
    sp.audio_file("forward")
    assert len(n) == 2


def test_version_changes_with_word_model(tmp_path):
    c = openai_cfg(tmp_path)
    v1 = tts.Speaker(c).version
    c.OPENAI_TTS_WORD_MODEL = "tts-1"
    assert tts.Speaker(c).version != v1


def test_tts_route(tmp_path, monkeypatch):
    monkeypatch.setenv("DATABASE", str(tmp_path / "t.db"))
    monkeypatch.setenv("AUDIO_DIR", str(tmp_path / "audio"))
    monkeypatch.setenv("AZURE_SPEECH_KEY", "k")
    monkeypatch.setenv("AZURE_SPEECH_REGION", "westus2")
    monkeypatch.delenv("DICTA_PASSWORD", raising=False)
    monkeypatch.setattr(tts, "_post", lambda url, data, headers, timeout=30:
                        VOICED if is_pcm_request(data, headers) else b"ID3fake")
    import config
    import app as app_module
    importlib.reload(config)
    importlib.reload(app_module)
    c = app_module.app.test_client()
    items = c.get("/api/items").get_json()
    assert items["tts"] == "azure" and items["tts_version"]
    example = items["items"][0]["example"]
    r = c.get("/api/tts", query_string={"text": example, "v": items["tts_version"]})
    assert r.status_code == 200 and r.mimetype == "audio/mpeg" and r.data == b"ID3fake"
    assert "no-cache" in r.headers["Cache-Control"] and "immutable" not in r.headers["Cache-Control"]
    assert c.get("/api/tts", query_string={"text": example},
                 headers={"If-None-Match": r.headers["ETag"]}).status_code == 304
    w = c.get("/api/tts", query_string={"text": "Requirements"})
    assert w.status_code == 200 and w.mimetype == "audio/wav"
    # words that only appear in an expression ("tune" vs the example's "tuned")
    assert c.get("/api/tts", query_string={"text": "tune"}).status_code == 200
    assert c.get("/api/tts", query_string={"text": "tune hyperparameters"}).status_code == 200
    assert c.get("/api/tts", query_string={"text": "say anything I want"}).status_code == 404
