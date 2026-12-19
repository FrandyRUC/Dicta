"""Transcription by Azure, judging and translation by Claude (or OpenAI), chosen in .env."""
import json
from types import SimpleNamespace

import pytest

import judge as judge_mod
import llm
import stt as stt_mod
import translate as translate_mod
from tts import TTSError


def cfg(**kw):
    base = dict(STT_PROVIDER="auto", OPENAI_API_KEY="", AZURE_SPEECH_KEY="", AZURE_SPEECH_REGION="",
                OPENAI_STT_MODEL="m", JUDGE_PROVIDER="auto", ANTHROPIC_API_KEY="",
                ANTHROPIC_FAST_MODEL="claude-haiku-5-5", ANTHROPIC_TEXT_MODEL="claude-sonnet-5-5",
                OPENAI_TEXT_MODEL="gpt-text", OPENAI_JUDGE_MODEL="gpt-fast", OPENAI_JUDGE_TIER="ultrafast")
    base.update(kw)
    return SimpleNamespace(**base)


def test_stt_provider_choice():
    T = stt_mod.Transcriber
    assert T(cfg()).provider is None
    assert T(cfg(OPENAI_API_KEY="k")).provider == "openai"
    assert T(cfg(AZURE_SPEECH_KEY="a", AZURE_SPEECH_REGION="westus2")).provider == "azure"
    both = dict(OPENAI_API_KEY="k", AZURE_SPEECH_KEY="a", AZURE_SPEECH_REGION="westus2")
    assert T(cfg(**both)).provider == "openai"                      # auto prefers OpenAI
    assert T(cfg(STT_PROVIDER="azure", **both)).provider == "azure"  # unless told otherwise
    assert T(cfg(STT_PROVIDER="azure", OPENAI_API_KEY="k")).provider is None
    assert T(cfg(STT_PROVIDER="browser", **both)).provider is None


def test_azure_pieces_use_short_audio_and_recordings_use_fast():
    calls = []
    def short(blob, region, key, timeout=30):
        calls.append(("short", region)); return "short text"
    def fast(blob, mime, filename, region, key, phrases=(), timeout=90):
        calls.append(("fast", mime, tuple(phrases))); return "fast text"
    t = stt_mod.Transcriber(cfg(STT_PROVIDER="azure", AZURE_SPEECH_KEY="a", AZURE_SPEECH_REGION="westus2"),
                            azure={"short": short, "fast": fast})
    assert t.transcribe(b"x" * 1000, "audio/wav", "p.wav", "We use DeepFM") == "short text"
    assert t.transcribe(b"x" * 1000, "audio/webm", "a.webm", "We use DeepFM and MMoE") == "fast text"
    assert calls == [("short", "westus2"), ("fast", "audio/webm", ("DeepFM", "MMoE"))]


def test_azure_short_falls_back_to_fast():
    def short(*a, **k):
        raise stt_mod.STTError("boom")
    t = stt_mod.Transcriber(cfg(STT_PROVIDER="azure", AZURE_SPEECH_KEY="a", AZURE_SPEECH_REGION="r"),
                            azure={"short": short, "fast": lambda *a, **k: "fast"})
    assert t.transcribe(b"x", "audio/wav", "p.wav", "") == "fast"


def test_azure_replies_are_read(monkeypatch):
    replies = [json.dumps({"RecognitionStatus": "Success", "DisplayText": "Hello there."}).encode(),
               json.dumps({"RecognitionStatus": "NoMatch"}).encode(),
               json.dumps({"combinedPhrases": [{"text": "First part."}, {"text": "Second."}]}).encode()]
    seen = []
    def post(url, data, headers, timeout=30):
        seen.append((url, headers.get("Content-Type", "")))
        return replies.pop(0)
    monkeypatch.setattr(stt_mod, "_post", post)
    assert stt_mod.azure_short(b"wav", "westus2", "k") == "Hello there."
    assert stt_mod.azure_short(b"wav", "westus2", "k") == ""
    assert stt_mod.azure_fast(b"webm", "audio/webm", "a.webm", "westus2", "k") == "First part. Second."
    assert "westus2.stt.speech.microsoft.com" in seen[0][0] and "samplerate=16000" in seen[0][1]
    assert "transcriptions:transcribe?api-version=2024-11-15" in seen[2][0] and seen[2][1].startswith("multipart/form-data")


def test_azure_fast_retries_without_phrase_list_on_400(monkeypatch):
    bodies = []
    def post(url, data, headers, timeout=30):
        bodies.append(data)
        if len(bodies) == 1:
            raise TTSError("HTTP 400: bad phraseList", status=400)
        return json.dumps({"combinedPhrases": [{"text": "ok"}]}).encode()
    monkeypatch.setattr(stt_mod, "_post", post)
    assert stt_mod.azure_fast(b"a", "audio/webm", "a.webm", "r", "k", ["DeepFM"]) == "ok"
    assert b"phraseList" in bodies[0] and b"phraseList" not in bodies[1]


def test_judge_uses_claude_when_its_key_is_set(monkeypatch):
    sent = {}
    def post(url, data, headers, timeout=30):
        sent.update(url=url, body=json.loads(data), headers=headers)
        reply = {"meaning": 90, "expression": 80, "corrected": "Fine.", "tips": [], "phrase_note": ""}
        return json.dumps({"content": [{"type": "text", "text": json.dumps(reply)}]}).encode()
    monkeypatch.setattr(llm, "_post", post)
    j = judge_mod.Judge(cfg(ANTHROPIC_API_KEY="ak", OPENAI_API_KEY="ok"))
    assert j.provider == "anthropic" and j.enabled and j.text_model == "claude-sonnet-5-5"
    out = j.judge("Fine.", "很好", [], "fine")
    assert out["meaning"] == 90 and out["model"] == "claude-haiku-5-5"
    assert sent["url"] == llm.ANTHROPIC_URL and sent["headers"]["x-api-key"] == "ak"
    assert sent["headers"]["anthropic-version"] == "2023-06-01"
    assert sent["body"]["model"] == "claude-haiku-5-5" and sent["body"]["system"] == judge_mod.INSTRUCTIONS
    assert sent["body"]["messages"][0]["role"] == "user"


def test_provider_can_be_forced_and_errors_name_the_missing_key():
    assert llm.provider(cfg(ANTHROPIC_API_KEY="ak", JUDGE_PROVIDER="openai")) == "openai"
    j = judge_mod.Judge(cfg(JUDGE_PROVIDER="anthropic"))
    assert not j.enabled
    with pytest.raises(judge_mod.JudgeError, match="ANTHROPIC_API_KEY"):
        j.judge_answer({"kind": "behavioural", "text": "Q"}, "x")


def test_claude_error_status_reaches_the_judge(monkeypatch):
    def post(*a, **k):
        raise TTSError("HTTP 401: invalid x-api-key", status=401)
    monkeypatch.setattr(llm, "_post", post)
    with pytest.raises(judge_mod.JudgeError) as e:
        judge_mod.anthropic_judge("p", "bad", "claude-haiku-5-5")
    assert e.value.status == 401


def test_translator_follows_the_provider(monkeypatch):
    class Store:
        saved = {}
        def translation(self, t): return self.saved.get(t)
        def save_translation(self, t, zh, model): self.saved[t] = (zh, model)
    monkeypatch.setattr(llm, "_post", lambda url, data, headers, timeout=30:
                        json.dumps({"content": [{"type": "text", "text": "你好"}]}).encode())
    store = Store()
    tr = translate_mod.Translator(cfg(ANTHROPIC_API_KEY="ak"), store)
    assert tr.enabled and tr.model == "claude-haiku-5-5"
    assert tr.translate("Hello") == "你好" and store.saved["Hello"] == ("你好", "claude-haiku-5-5")
