"""Listen & Repeat end to end through the API: start a session, hear a sentence by id,
submit recordings, see the reveal, retry, and read the session summary."""
import importlib
import io
import json

import pytest

import stt as stt_mod

SAMPLE = "Let me clarify the requirements before discussing the architecture."


@pytest.fixture()
def env(tmp_path, monkeypatch):
    monkeypatch.setenv("DATABASE", str(tmp_path / "t.db"))
    monkeypatch.setenv("RECORDINGS_DIR", str(tmp_path / "rec"))
    monkeypatch.setenv("AUDIO_DIR", str(tmp_path / "audio"))
    monkeypatch.setenv("INTERACTION_FILE", str(tmp_path / "none.md"))
    monkeypatch.delenv("DICTA_PASSWORD", raising=False)
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    monkeypatch.setenv("AZURE_SPEECH_KEY", "k")
    monkeypatch.setenv("AZURE_SPEECH_REGION", "westus2")
    monkeypatch.setenv("STT_PROVIDER", "azure")
    import config
    import app as app_module
    importlib.reload(config)
    importlib.reload(app_module)
    app_module.app.config["TESTING"] = True
    heard = {"text": SAMPLE}
    calls = {"short": 0, "pa": []}

    def short(blob, region, key, timeout=30):
        calls["short"] += 1
        if heard["text"] is None:
            raise stt_mod.STTError("HTTP 503: down")
        return heard["text"]

    def fast(*a, **k):
        if heard["text"] is None:          # the short-audio API failed and so does the fallback
            raise stt_mod.STTError("HTTP 503: down")
        raise AssertionError("a short WAV goes to the short-audio API")
    app_module.transcriber.azure = {"short": short, "fast": fast}

    def pa(blob, region, key, reference, timeout=30):
        calls["pa"].append(reference)
        return {"PronScore": 81, "AccuracyScore": 84, "FluencyScore": 90,
                "Words": [{"Word": w, "AccuracyScore": 85, "ErrorType": "None"} for w in reference.split()]}
    monkeypatch.setattr(app_module, "listening_pa", pa)
    return app_module, app_module.app.test_client(), heard, calls


def wav(seconds=1.0):
    n = int(16000 * seconds)
    data = b"\x00\x00" * n
    header = (b"RIFF" + (36 + len(data)).to_bytes(4, "little") + b"WAVEfmt " + (16).to_bytes(4, "little")
              + (1).to_bytes(2, "little") + (1).to_bytes(2, "little") + (16000).to_bytes(4, "little")
              + (32000).to_bytes(4, "little") + (2).to_bytes(2, "little") + (16).to_bytes(2, "little")
              + b"data" + len(data).to_bytes(4, "little"))
    return header + data


def submit(client, session, item_id, plays=1, audio=None, mime="audio/wav"):
    return client.post("/api/listening/attempts", content_type="multipart/form-data", data={
        "session": session, "item_id": item_id, "plays": str(plays), "first_play_at": "1766000000.5",
        "last_play_at": "1766000004.0", "to_record_s": "6.2", "record_s": "4.1",
        "audio": (io.BytesIO(audio if audio is not None else wav()), "rec.wav", mime)})


def start(client, **body):
    r = client.post("/api/listening/sessions", json=body)
    assert r.status_code == 200, r.get_json()
    return r.get_json()


def test_overview_lists_levels_and_topics(env):
    _, client, _, _ = env
    d = client.get("/api/listening").get_json()
    assert [lv["level"] for lv in d["levels"]] == [1, 2, 3]
    assert sum(lv["sentences"] for lv in d["levels"]) == 8          # the sample's 8 example sentences
    assert d["ready"] == {"voice": "azure", "stt": "azure", "pronunciation": True}
    assert d["recent"] == []


def test_session_hides_the_text(env):
    _, client, _, _ = env
    s = start(client)
    assert s["browser_voice"] is False
    assert 1 <= len(s["sentences"]) <= 8
    assert all("text" not in x for x in s["sentences"])
    assert "Let me clarify" not in json.dumps(s)
    assert client.post("/api/listening/sessions", json={"level": 9}).status_code == 400
    assert client.post("/api/listening/sessions", json={"topic": "Nope"}).status_code == 400


def test_audio_is_served_by_id(env, tmp_path):
    app_module, client, _, _ = env
    clip = tmp_path / "x.mp3"
    clip.write_bytes(b"ID3fake")
    seen = []
    app_module.speaker.audio_file = lambda text: (seen.append(text), clip)[1]
    s = start(client)
    sid = s["sentences"][0]["id"]
    r = client.get(f"/api/listening/audio/{sid}")
    assert r.status_code == 200 and r.data == b"ID3fake" and r.mimetype == "audio/mpeg"
    assert len(seen) == 1 and seen[0]
    assert client.get("/api/listening/audio/nope").status_code == 404


def find(s, client, app_module):
    """The session's sentence whose text is SAMPLE."""
    pool = {x["id"]: x for x in app_module._listening_pool()}
    return next(x["id"] for x in s["sentences"] if pool[x["id"]]["text"] == SAMPLE)


def test_first_attempt_reveal_retry_and_summary(env):
    app_module, client, heard, calls = env
    s = start(client, level=1)
    item = find(s, client, app_module)

    heard["text"] = "Let me clarify requirements before the architecture"
    r = submit(client, s["session"], item, plays=3)
    assert r.status_code == 200, r.get_json()
    d = r.get_json()
    assert d["attempt"] == {"id": d["attempt"]["id"], "attempt_no": 1, "coached": False}
    assert d["reference"] == SAMPLE and d["first"] is None
    words = {w["text"] + str(w["i"]): w["status"] for w in d["result"]["words"]}
    # Azure (stubbed) heard every word clearly, so the transcript's gaps are not called errors
    assert words["discussing6"] == "uncertain" and words["the3"] == "uncertain"
    assert d["result"]["pronunciation"]["pron"] == 81
    assert calls["pa"] == [SAMPLE]                                   # no abbreviations to spell out here

    heard["text"] = SAMPLE
    d2 = submit(client, s["session"], item, plays=1).get_json()
    assert d2["attempt"]["attempt_no"] == 2 and d2["attempt"]["coached"] is True
    assert d2["first"]["attempt_no"] == 1 and d2["first"]["replays"] == 2   # 3 plays = first listen + 2 replays

    rows = app_module.store.listening_attempts(session=s["session"])
    assert [r["attempt_no"] for r in rows] == [1, 2]
    assert rows[0]["transcript"] == "Let me clarify requirements before the architecture"   # kept as it was
    assert rows[1]["replays"] == 1                                    # a retry's plays all count

    summ = client.get(f"/api/listening/sessions/{s['session']}/summary").get_json()
    assert summ["summary"]["sentences"] == 1 and summ["summary"]["retried"] == 1
    assert [x["id"] for x in summ["sentences"]] == [item]            # sentences not reached stay hidden
    assert client.get(f"/api/listening/attempts/{rows[0]['id']}/audio").status_code == 200

    over = client.get("/api/listening").get_json()
    assert over["recent"][0]["id"] == s["session"]


def test_system_failures_save_nothing(env):
    app_module, client, heard, _ = env
    s = start(client)
    item = s["sentences"][0]["id"]
    heard["text"] = None
    r = submit(client, s["session"], item)
    assert r.status_code == 502 and r.get_json()["retry"] is True
    heard["text"] = ""
    r = submit(client, s["session"], item)
    assert r.status_code == 422 and r.get_json()["no_speech"] is True
    assert app_module.store.listening_attempts(session=s["session"]) == []


def test_bad_requests(env):
    _, client, _, _ = env
    s = start(client)
    item = s["sentences"][0]["id"]
    assert submit(client, "nope", item).status_code == 400
    assert submit(client, s["session"], "other").status_code == 400
    assert submit(client, s["session"], item, audio=b"").status_code == 400
    assert submit(client, s["session"], item, mime="text/plain").status_code == 400
    r = client.post("/api/listening/attempts", data={"session": s["session"], "item_id": item, "plays": "-1",
                                                     "audio": (io.BytesIO(wav()), "r.wav", "audio/wav")})
    assert r.status_code == 400


def test_pronunciation_failure_still_evaluates_listening(env, monkeypatch):
    app_module, client, heard, _ = env

    def broken(*a, **k):
        raise stt_mod.STTError("HTTP 500")
    monkeypatch.setattr(app_module, "listening_pa", broken)
    s = start(client)
    d = submit(client, s["session"], s["sentences"][0]["id"]).get_json()
    assert d["result"]["pronunciation"] is None and d["pronunciation_error"]


def test_webm_upload_is_transcribed_but_not_assessed(env):
    app_module, client, heard, calls = env
    app_module.transcriber.azure["fast"] = lambda *a, **k: SAMPLE
    s = start(client)
    d = submit(client, s["session"], s["sentences"][0]["id"], audio=b"webmdata", mime="audio/webm").get_json()
    assert d["ok"] and d["result"]["pronunciation"] is None and calls["pa"] == []


def test_without_speech_recognition_nothing_is_faked(env, monkeypatch):
    app_module, client, _, _ = env
    monkeypatch.setattr(app_module.Config, "AZURE_SPEECH_KEY", "")
    monkeypatch.setattr(app_module.speaker, "provider", None)
    s = start(client)
    assert s["browser_voice"] is True and all(x.get("text") for x in s["sentences"])
    r = submit(client, s["session"], s["sentences"][0]["id"])
    assert r.status_code == 503


def test_azure_pronunciation_request(monkeypatch):
    sent = {}

    def post(url, data, headers, timeout=30):
        sent.update(url=url, headers=headers)
        return json.dumps({"RecognitionStatus": "Success", "NBest": [{"PronScore": 70, "Words": []}]}).encode()
    monkeypatch.setattr(stt_mod, "_post", post)
    out = stt_mod.azure_pronunciation(b"wav", "westus2", "key", "We use M M O E.")
    assert out == {"PronScore": 70, "Words": []}
    assert "format=detailed" in sent["url"]
    import base64
    params = json.loads(base64.b64decode(sent["headers"]["Pronunciation-Assessment"]))
    assert params["ReferenceText"] == "We use M M O E." and params["EnableMiscue"] == "True"
    monkeypatch.setattr(stt_mod, "_post", lambda *a, **k: json.dumps({"RecognitionStatus": "NoMatch"}).encode())
    assert stt_mod.azure_pronunciation(b"wav", "r", "k", "x") is None
