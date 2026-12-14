import importlib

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


def test_provider_choice(tmp_path):
    c = Cfg(); c.AUDIO_DIR = tmp_path
    assert tts.Speaker(c).provider == "azure"
    c.AZURE_SPEECH_KEY = ""
    assert tts.Speaker(c).provider is None
    c.OPENAI_API_KEY = "sk"
    assert tts.Speaker(c).provider == "openai"
    c.TTS_PROVIDER = "browser"
    assert tts.Speaker(c).provider is None


def test_azure_request_and_cache(tmp_path, monkeypatch):
    calls = []

    def fake_post(url, data, headers, timeout=30):
        calls.append((url, data, headers))
        return b"ID3fake"

    monkeypatch.setattr(tts, "_post", fake_post)
    c = Cfg(); c.AUDIO_DIR = tmp_path
    sp = tts.Speaker(c)
    p1 = sp.audio_file("Trade-offs & <latency>")
    p2 = sp.audio_file("Trade-offs & <latency>")
    assert p1 == p2 and p1.read_bytes() == b"ID3fake"
    assert len(calls) == 1
    url, data, headers = calls[0]
    assert url == "https://westus2.tts.speech.microsoft.com/cognitiveservices/v1"
    assert b"Trade-offs &amp; &lt;latency&gt;" in data
    assert b"en-US-AvaMultilingualNeural" in data
    assert headers["X-Microsoft-OutputFormat"].endswith("mp3")


def test_tts_route(tmp_path, monkeypatch):
    monkeypatch.setenv("DATABASE", str(tmp_path / "t.db"))
    monkeypatch.setenv("AUDIO_DIR", str(tmp_path / "audio"))
    monkeypatch.setenv("AZURE_SPEECH_KEY", "k")
    monkeypatch.setenv("AZURE_SPEECH_REGION", "westus2")
    monkeypatch.delenv("DICTA_PASSWORD", raising=False)
    monkeypatch.setattr(tts, "_post", lambda *a, **k: b"ID3fake")
    import config
    import app as app_module
    importlib.reload(config)
    importlib.reload(app_module)
    c = app_module.app.test_client()
    items = c.get("/api/items").get_json()
    assert items["tts"] == "azure"
    example = items["items"][0]["example"]
    assert items["tts_version"]
    r = c.get("/api/tts", query_string={"text": example, "v": items["tts_version"]})
    assert r.status_code == 200 and r.mimetype == "audio/mpeg" and r.data == b"ID3fake"
    # must be revalidated, never cached as immutable
    assert "no-cache" in r.headers["Cache-Control"] and "immutable" not in r.headers["Cache-Control"]
    etag = r.headers["ETag"]
    assert c.get("/api/tts", query_string={"text": example}, headers={"If-None-Match": etag}).status_code == 304
    assert c.get("/api/tts", query_string={"text": "Requirements"}).status_code == 200
    # words that only appear in an expression ("tune" vs the example's "tuned")
    assert c.get("/api/tts", query_string={"text": "tune"}).status_code == 200
    assert c.get("/api/tts", query_string={"text": "tune hyperparameters"}).status_code == 200
    assert c.get("/api/tts", query_string={"text": "say anything I want"}).status_code == 404
    # a clip the page found broken is dropped and made again on the next request
    calls = []
    monkeypatch.setattr(tts, "_post", lambda *a, **k: calls.append(1) or b"ID3new")
    assert c.delete("/api/tts", query_string={"text": example}).get_json() == {"removed": True}
    assert c.get("/api/tts", query_string={"text": example}).data == b"ID3new" and calls == [1]
    assert c.delete("/api/tts", query_string={"text": "say anything I want"}).status_code == 404


def test_retry_on_rate_limit(tmp_path, monkeypatch):
    attempts = []

    def flaky(*a, **k):
        attempts.append(1)
        if len(attempts) < 3:
            raise tts.TTSError("HTTP 429: slow down", status=429)
        return b"ID3ok"

    monkeypatch.setattr(tts, "_post", flaky)
    monkeypatch.setattr(tts.time, "sleep", lambda s: None)
    c = Cfg(); c.AUDIO_DIR = tmp_path
    assert tts.Speaker(c).audio_file("forward").read_bytes() == b"ID3ok"
    assert len(attempts) == 3


def test_no_retry_on_auth_error(tmp_path, monkeypatch):
    attempts = []

    def denied(*a, **k):
        attempts.append(1)
        raise tts.TTSError("HTTP 401: bad key", status=401)

    monkeypatch.setattr(tts, "_post", denied)
    c = Cfg(); c.AUDIO_DIR = tmp_path
    with pytest.raises(tts.TTSError):
        tts.Speaker(c).audio_file("forward")
    assert len(attempts) == 1


def test_single_words_use_word_model(tmp_path, monkeypatch):
    bodies = []
    monkeypatch.setattr(tts, "_post", lambda url, data, headers, timeout=30: bodies.append(data) or b"ID3")
    c = Cfg(); c.AUDIO_DIR = tmp_path; c.AZURE_SPEECH_KEY = ""; c.OPENAI_API_KEY = "sk"
    sp = tts.Speaker(c)
    sp.audio_file("forward")
    sp.audio_file("We can move the discussion forward.")
    import json as _json
    word, sentence = (_json.loads(b) for b in bodies)
    assert word["model"] == "tts-1-hd" and word["input"] == "forward." and "instructions" not in word
    assert sentence["model"] == "gpt-4o-mini-tts"
    assert sentence["instructions"] == tts.SENTENCE_STYLE
    assert sp.cache_path("forward") != sp.cache_path("We can move the discussion forward.")


def test_word_model_falls_back_when_voice_unsupported(tmp_path, monkeypatch):
    import json as _json
    models = []

    def post(url, data, headers, timeout=30):
        body = _json.loads(data)
        models.append(body["model"])
        if body["model"] == "tts-1-hd":
            raise tts.TTSError("HTTP 400: voice not supported", status=400)
        return b"ID3"

    monkeypatch.setattr(tts, "_post", post)
    c = Cfg(); c.AUDIO_DIR = tmp_path; c.AZURE_SPEECH_KEY = ""; c.OPENAI_API_KEY = "sk"
    c.OPENAI_TTS_VOICE = "ballad"
    assert tts.Speaker(c).audio_file("forward").read_bytes() == b"ID3"
    assert models == ["tts-1-hd", "gpt-4o-mini-tts"]


def test_forget_regenerates(tmp_path, monkeypatch):
    n = []
    monkeypatch.setattr(tts, "_post", lambda *a, **k: n.append(1) or b"ID3")
    c = Cfg(); c.AUDIO_DIR = tmp_path
    sp = tts.Speaker(c)
    sp.audio_file("forward")
    assert sp.forget("forward") is True
    sp.audio_file("forward")
    assert len(n) == 2


def test_version_changes_with_word_model(tmp_path):
    c = Cfg(); c.AUDIO_DIR = tmp_path; c.AZURE_SPEECH_KEY = ""; c.OPENAI_API_KEY = "sk"
    v1 = tts.Speaker(c).version
    c.OPENAI_TTS_WORD_MODEL = "tts-1"
    assert tts.Speaker(c).version != v1


def test_word_on_the_main_model_is_read_as_an_utterance(tmp_path, monkeypatch):
    """When the word model is gone (404) or set to the main model, a lone word
    still goes in as "estimate." with the word style."""
    import json as _json
    bodies = []

    def post(url, data, headers, timeout=30):
        body = _json.loads(data)
        bodies.append(body)
        if body["model"] == "tts-1-hd":
            raise tts.TTSError("HTTP 404: model not found", status=404)
        return b"ID3"

    monkeypatch.setattr(tts, "_post", post)
    c = Cfg(); c.AUDIO_DIR = tmp_path; c.AZURE_SPEECH_KEY = ""; c.OPENAI_API_KEY = "sk"
    tts.Speaker(c).audio_file("estimate")
    assert [b["model"] for b in bodies] == ["tts-1-hd", "gpt-4o-mini-tts"]
    assert bodies[1]["input"] == "estimate." and bodies[1]["instructions"] == tts.WORD_STYLE

    bodies.clear()
    c2 = Cfg(); c2.AUDIO_DIR = tmp_path / "b"; c2.AZURE_SPEECH_KEY = ""; c2.OPENAI_API_KEY = "sk"
    c2.OPENAI_TTS_WORD_MODEL = "gpt-4o-mini-tts"
    tts.Speaker(c2).audio_file("estimate")
    assert bodies[0]["input"] == "estimate."


def test_default_word_model_is_tts_1_hd(monkeypatch):
    monkeypatch.delenv("OPENAI_TTS_WORD_MODEL", raising=False)
    import config
    importlib.reload(config)
    assert config.Config.OPENAI_TTS_WORD_MODEL == "tts-1-hd"


def test_word_model_refusal_is_reported(tmp_path, monkeypatch):
    """A voice the word model lacks: the word is made by the main model, and synthesise() says so."""
    import json as _json
    models = []

    def post(url, data, headers, timeout=30):
        body = _json.loads(data)
        models.append(body["model"])
        if body["model"] == "tts-1-hd":
            raise tts.TTSError("HTTP 400: voice not supported", status=400)
        return b"ID3"

    monkeypatch.setattr(tts, "_post", post)
    c = Cfg(); c.AUDIO_DIR = tmp_path; c.AZURE_SPEECH_KEY = ""; c.OPENAI_API_KEY = "sk"
    audio, made_by = tts.Speaker(c).synthesise("forward")
    assert audio == b"ID3" and made_by == c.OPENAI_TTS_MODEL
    assert models == ["tts-1-hd", c.OPENAI_TTS_MODEL]
    assert not list(tmp_path.iterdir())          # synthesise() does not touch the cache
