import importlib
import io
import os

import pytest


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("DATABASE", str(tmp_path / "t.db"))
    monkeypatch.setenv("RECORDINGS_DIR", str(tmp_path / "rec"))
    monkeypatch.delenv("DICTA_PASSWORD", raising=False)
    monkeypatch.delenv("AZURE_SPEECH_KEY", raising=False)
    # the sample content alone, unless a test asks for the interaction expressions
    monkeypatch.setenv("INTERACTION_FILE", str(tmp_path / "none.md"))
    import config
    import app as app_module
    importlib.reload(config)
    importlib.reload(app_module)
    app_module.app.config["TESTING"] = True
    return app_module.app.test_client()


def test_items_and_attempt_flow(client):
    data = client.get("/api/items").get_json()
    assert data["engine"] == "browser"
    item = data["items"][0]
    assert item["stage"] == 0

    r = client.post("/api/attempts", json={
        "item_id": item["id"], "engine": "browser", "score": 90,
        "problem_words": ["Architecture"],
    })
    assert r.status_code == 200
    body = r.get_json()
    assert body["stage_before"] == 0 and body["item"]["stage"] == 1
    assert [a["key"] for a in body["achievements"]] == ["first_pass"]

    again = {i["id"]: i for i in client.get("/api/items").get_json()["items"]}[item["id"]]
    assert again["attempts"] == 1 and again["best"] == 90
    # passing on one day is stage 1; a second day is needed for stage 2
    assert again["stage"] == 1 and again["passed_today"]

    progress = client.get("/api/progress").get_json()
    assert progress["totals"]["stages"][1] == 1
    assert progress["problem_words"] == [{"word": "architecture", "count": 1}]
    assert progress["today"] == 1


def test_attempt_validation(client):
    item_id = client.get("/api/items").get_json()["items"][0]["id"]
    assert client.post("/api/attempts", json={"item_id": "nope", "engine": "browser", "score": 1}).status_code == 400
    assert client.post("/api/attempts", json={"item_id": item_id, "engine": "x", "score": 1}).status_code == 400
    assert client.post("/api/attempts", json={"item_id": item_id, "engine": "azure", "score": 150}).status_code == 400


def test_speech_token_needs_config(client):
    assert client.get("/api/speech-token").status_code == 404


def test_password_gate(tmp_path, monkeypatch):
    monkeypatch.setenv("DATABASE", str(tmp_path / "t.db"))
    monkeypatch.setenv("DICTA_PASSWORD", "secret")
    import config
    import app as app_module
    importlib.reload(config)
    importlib.reload(app_module)
    c = app_module.app.test_client()
    assert c.get("/api/items").status_code == 401
    assert c.get("/").status_code == 302
    c.post("/login", data={"password": "wrong"})
    assert c.get("/api/items").status_code == 401
    c.post("/login", data={"password": "secret"})
    assert c.get("/api/items").status_code == 200
    os.environ.pop("DICTA_PASSWORD", None)


def test_today_queue_and_day_done(client):
    items = client.get("/api/items").get_json()["items"]
    today = client.get("/api/today").get_json()
    assert today["done"] is False and today["streak"] == 0
    # the sample is small: every sentence is new, top 25 first
    assert today["counts"]["new"] == min(8, len(items))
    first = today["queue"][0]["id"]
    client.post("/api/attempts", json={"item_id": first, "engine": "browser", "score": 50})
    again = client.get("/api/today").get_json()
    # tried today: not offered again today, and it used one of today's new slots
    assert first not in [q["id"] for q in again["queue"]]
    assert again["counts"]["new"] == today["counts"]["new"] - 1
    more = client.get("/api/today?extra=8").get_json()
    assert more["counts"]["new"] == min(15, len(items) - 1)

    r = client.post("/api/day-done").get_json()
    assert r["streak"] == 1
    assert client.get("/api/today").get_json()["done"] is True


def test_recordings_keep_first_and_latest(client):
    item_id = client.get("/api/items").get_json()["items"][0]["id"]
    import io

    def upload(data, score):
        return client.post("/api/recordings", data={
            "item_id": item_id, "score": str(score),
            "audio": (io.BytesIO(data), "a.webm", "audio/webm"),
        }, content_type="multipart/form-data")

    assert upload(b"one", 40).get_json()["saved"] == ["first", "latest"]
    assert upload(b"two", 92).get_json()["saved"] == ["latest"]
    assert client.get(f"/api/recordings/{item_id}/first").data == b"one"
    assert client.get(f"/api/recordings/{item_id}/latest").data == b"two"
    assert client.get(f"/api/recordings/{item_id}/other").status_code == 404
    bad = client.post("/api/recordings", data={
        "item_id": "../x", "audio": (io.BytesIO(b"x"), "a.webm", "audio/webm")},
        content_type="multipart/form-data")
    assert bad.status_code == 400

    summary = client.get("/api/summary").get_json()
    assert summary["best"]["gain"] == 52 and summary["best"]["item"]["id"] == item_id


def test_sentence_translation_made_once(client, monkeypatch):
    import app as app_module
    calls = []

    def fake(text, key, model):
        calls.append((text, model))
        return "先说清楚需求，再讨论架构。"

    item = client.get("/api/items").get_json()["items"][0]
    # no key: the page is told there is no translation
    monkeypatch.setattr(app_module.Config, "OPENAI_API_KEY", "")
    assert client.get("/api/items").get_json()["translation"] is False
    assert client.get(f"/api/translation/{item['id']}").status_code == 404

    monkeypatch.setattr(app_module.Config, "OPENAI_API_KEY", "sk-test")
    monkeypatch.setattr(app_module.translator, "call", fake)
    for _ in range(3):
        r = client.get(f"/api/translation/{item['id']}")
        assert r.status_code == 200 and r.get_json()["zh"] == "先说清楚需求，再讨论架构。"
    assert calls == [(item["example"], app_module.Config.OPENAI_TEXT_MODEL)]
    assert client.get("/api/translation/nope").status_code == 404

    # a saved translation keeps working after the key is removed
    monkeypatch.setattr(app_module.Config, "OPENAI_API_KEY", "")
    assert client.get(f"/api/translation/{item['id']}").get_json()["zh"]


def test_translation_failure_is_reported(client, monkeypatch):
    import app as app_module
    from translate import TranslationError

    def broken(text, key, model):
        raise TranslationError("HTTP 500")

    monkeypatch.setattr(app_module.Config, "OPENAI_API_KEY", "sk-test")
    monkeypatch.setattr(app_module.translator, "call", broken)
    item = client.get("/api/items").get_json()["items"][0]
    r = client.get(f"/api/translation/{item['id']}")
    assert r.status_code == 502
    assert app_module.store.translation(item["example"]) is None


def test_reads_responses_api_reply():
    from translate import _output_text
    body = {"output": [
        {"type": "reasoning", "summary": []},
        {"type": "message", "content": [{"type": "output_text", "text": "  先说清楚需求。 "}]},
    ]}
    assert _output_text(body) == "先说清楚需求。"
    assert _output_text({"output_text": "好"}) == "好"


def test_word_drill_clears_problem_word(client):
    import app as app_module
    items = client.get("/api/items").get_json()["items"]
    item = items[0]
    for words in (["Ablation", "the"], ["ablation"], ["i'd", "metrics"]):
        client.post("/api/attempts", json={"item_id": item["id"], "engine": "browser",
                                           "score": 70, "problem_words": words})
    listed = {w["word"]: w["count"] for w in client.get("/api/progress").get_json()["problem_words"]}
    assert listed == {"ablation": 2, "metrics": 1}          # function words left out

    # a miss does not clear it; two passes in a row (cleared) do
    assert client.post("/api/word-attempts", json={"word": "ablation", "score": 40}).status_code == 200
    listed = {w["word"] for w in client.get("/api/progress").get_json()["problem_words"]}
    assert "ablation" in listed
    client.post("/api/word-attempts", json={"word": "Ablation", "score": 100, "cleared": True})
    listed = {w["word"] for w in client.get("/api/progress").get_json()["problem_words"]}
    assert listed == {"metrics"}

    # read wrong in a sentence again later: back on the list
    import time
    time.sleep(1.1)
    client.post("/api/attempts", json={"item_id": item["id"], "engine": "browser",
                                       "score": 70, "problem_words": ["ablation"]})
    listed = {w["word"]: w["count"] for w in client.get("/api/progress").get_json()["problem_words"]}
    assert listed["ablation"] == 1

    assert client.post("/api/word-attempts", json={"word": "<b>", "score": 50}).status_code == 400
    assert client.post("/api/word-attempts", json={"word": "ok", "score": 500}).status_code == 400


def test_ipa_from_dictionary_and_model(client, monkeypatch):
    import app as app_module
    r = client.get("/api/ipa/obligation").get_json()
    assert r == {"ipa": "/ˌɑːbləˈɡeɪʃən/", "source": "cmu"}
    assert client.get("/api/ipa/ran").get_json()["ipa"] == "/ræn/"
    assert client.get("/api/ipa/high-order").get_json() == {"ipa": "/haɪˈɔːrdɚ/", "source": "cmu"}

    # a model name the dictionary does not have: asked once, then kept
    calls = []

    def fake(text, key, model, instructions):
        calls.append(text)
        return "/ˈdiːp ˌefˈem/"

    monkeypatch.setattr(app_module.Config, "OPENAI_API_KEY", "")
    assert client.get("/api/ipa/DeepFM").status_code == 404
    monkeypatch.setattr(app_module.Config, "OPENAI_API_KEY", "sk-test")
    monkeypatch.setattr(app_module.pronouncer, "call", fake)
    for _ in range(2):
        assert client.get("/api/ipa/DeepFM").get_json() == {"ipa": "/ˈdiːp ˌefˈem/", "source": "model"}
    assert calls == ["DeepFM"]
    assert client.get("/api/ipa/a%20b").status_code == 400
    assert client.get("/api/ipa/a$b").status_code == 400


def test_arpabet_to_ipa():
    from pronounce import Dictionary, arpabet_to_ipa
    d = Dictionary()
    expect = {
        "ran": "ræn", "obligation": "ˌɑːbləˈɡeɪʃən", "ablation": "əˈbleɪʃən",
        "accessed": "ˈæksest", "immediate": "ɪˈmiːdiət", "unexpected": "ˌʌnɪkˈspektɪd",
        "metrics": "ˈmetrɪks", "skew": "skjuː", "computer": "kəmˈpjuːtɚ", "evaluate": "ɪˈvæljueɪt",
    }
    for word, ipa in expect.items():
        assert arpabet_to_ipa(d.phones(word)) == ipa, word


def test_transcribe_passes_terms_not_the_sentence(client, monkeypatch):
    import io
    import app as app_module
    seen = {}

    def fake(blob, mime, filename, key, model, prompt):
        seen.update(blob=blob, mime=mime, model=model, prompt=prompt)
        return "we replaced deep fm with mmoe"

    def post(audio=b"abc", ref="We replaced DeepFM with MMoE to model clicks."):
        return client.post("/api/transcribe", data={
            "reference": ref, "audio": (io.BytesIO(audio), "a.webm", "audio/webm")},
            content_type="multipart/form-data")

    monkeypatch.setattr(app_module.Config, "OPENAI_API_KEY", "")
    assert client.get("/api/items").get_json()["stt"] == "browser"
    assert post().status_code == 404
    monkeypatch.setattr(app_module.Config, "OPENAI_API_KEY", "sk-test")
    monkeypatch.setattr(app_module.transcriber, "call", fake)
    assert client.get("/api/items").get_json()["stt"] == "openai"
    r = post()
    assert r.status_code == 200 and r.get_json()["text"] == "we replaced deep fm with mmoe"
    assert "DeepFM, MMoE" in seen["prompt"] and "clicks" not in seen["prompt"]
    assert seen["mime"] == "audio/webm" and seen["model"] == app_module.Config.OPENAI_STT_MODEL
    assert post(audio=b"").status_code == 400
    # a score from this engine is accepted
    item = client.get("/api/items").get_json()["items"][0]
    assert client.post("/api/attempts", json={"item_id": item["id"], "engine": "openai", "score": 90}).status_code == 200


def test_multipart_body():
    from stt import _multipart, technical_terms
    body, ctype = _multipart({"model": "m"}, "file", "rec.webm", "audio/webm", b"\x00\x01")
    boundary = ctype.split("boundary=")[1]
    assert body.startswith(f"--{boundary}".encode()) and body.endswith(f"--{boundary}--\r\n".encode())
    assert b'name="model"\r\n\r\nm\r\n' in body and b"\x00\x01" in body
    assert technical_terms("Use DeepFM, then MMoE and GPT-4, not models or I'd.") == ["DeepFM", "MMoE", "GPT-4"]


def test_no_prompt_without_terms_and_echo_dropped(client, monkeypatch):
    import io
    import app as app_module
    from stt import prompt_for
    assert prompt_for("I ran an ablation study.") == ""
    assert prompt_for("We replaced DeepFM with MMoE.") == "DeepFM, MMoE"
    replies = {}

    def fake(blob, mime, filename, key, model, prompt):
        replies["prompt"] = prompt
        return replies["say"]

    monkeypatch.setattr(app_module.Config, "OPENAI_API_KEY", "sk-test")
    monkeypatch.setattr(app_module.transcriber, "call", fake)

    def post(ref):
        return client.post("/api/transcribe", data={
            "reference": ref, "audio": (io.BytesIO(b"abc"), "a.webm", "audio/webm")},
            content_type="multipart/form-data").get_json()["text"]

    replies["say"] = "Ablation."
    assert post("ablation") == "Ablation." and replies["prompt"] == ""
    replies["say"] = "DeepFM, MMoE."                   # the model copied the hint back
    assert post("We replaced DeepFM with MMoE.") == ""


def test_heard_text_and_word_recording_kept(client):
    import io
    import sqlite3
    import app as app_module
    item = client.get("/api/items").get_json()["items"][0]
    client.post("/api/attempts", json={"item_id": item["id"], "engine": "openai", "score": 50,
                                       "heard": "let me clarify the"})
    client.post("/api/word-attempts", json={"word": "ran", "score": 0, "heard": "Ren."})
    db = sqlite3.connect(app_module.Config.DATABASE)
    assert db.execute("SELECT heard FROM attempts").fetchone()[0] == "let me clarify the"
    assert db.execute("SELECT heard FROM word_attempts").fetchone()[0] == "Ren."
    r = client.post("/api/recordings", data={"word": "ran", "score": "0",
                    "audio": (io.BytesIO(b"w1"), "a.webm", "audio/webm")}, content_type="multipart/form-data")
    assert r.get_json()["saved"] == ["latest"]
    assert client.get("/api/recordings/word-ran/latest").data == b"w1"
    assert client.post("/api/recordings", data={"word": "../x", "audio": (io.BytesIO(b"x"), "a.webm", "audio/webm")},
                       content_type="multipart/form-data").status_code == 400


def test_compare_marks_the_sound_that_was_off(client):
    r = client.post("/api/compare", json={"pairs": [["metrics", "matrix"], ["rolled", "Road."],
                                                    ["engagement", "arrangement"], ["DeepFM", "deep"], ["x$y", "z"],
                                                    ["high-order", "High odor."], ["long-term", "long term"]]})
    res = r.get_json()["results"]
    bad = lambda x: [s["text"] for s in x["segments"] if s["bad"]]
    assert res[0]["near"] and bad(res[0]) == ["e"] and not res[0]["short"]
    assert res[1]["near"] and bad(res[1]) == ["l"]
    assert not res[2]["near"] and res[2]["distance"] == 4
    assert res[3] is None and res[4] is None
    # hyphenated words are compared part by part: order heard as odor
    assert res[5]["near"] and bad(res[5]) == ["ˈɔː", "r"]
    assert res[6]["distance"] == 0
    assert client.post("/api/compare", json={"pairs": [["a"]]}).status_code == 400


def test_word_states_due_resting_cleared(client, monkeypatch):
    import app as app_module
    from datetime import date, datetime
    item = client.get("/api/items").get_json()["items"][0]
    client.post("/api/attempts", json={"item_id": item["id"], "engine": "browser", "score": 60,
                                       "problem_words": ["metrics", "rolled", "ablation"]})
    w = client.get("/api/progress").get_json()["words"]
    assert {x["word"] for x in w["due"]} == {"metrics", "rolled", "ablation"} and not w["resting"]
    client.post("/api/word-attempts", json={"word": "metrics", "score": 60})            # tried, not passed
    client.post("/api/word-attempts", json={"word": "ablation", "score": 100, "cleared": True})
    w = client.get("/api/progress").get_json()["words"]
    assert [x["word"] for x in w["due"]] == ["rolled"]
    today = app_module.store.today()
    assert w["resting"][0]["word"] == "metrics" and w["resting"][0]["next_day"] > today.isoformat()
    assert [x["word"] for x in w["cleared"]] == ["ablation"]
    # the next day metrics is due again
    tomorrow = datetime.combine(date.fromordinal(today.toordinal() + 1), datetime.min.time(),
                                tzinfo=app_module.store.tz)
    monkeypatch.setattr(app_module.store, "now", lambda: tomorrow)
    w = client.get("/api/progress").get_json()["words"]
    assert {x["word"] for x in w["due"]} == {"metrics", "rolled"}


def test_static_files_carry_a_version(client):
    html = client.get("/").get_data(as_text=True)
    import re
    links = re.findall(r'(?:src|href)="(/static/[^"]+)"', html)
    assert links and all("?v=" in x for x in links), links


def test_selfcheck_routes(client, monkeypatch):
    import app as app_module
    info = client.get("/api/selfcheck").get_json()
    assert info["sample"]["sentence"] and info["sample"]["word"]
    assert info["sample"]["word"] in info["sample"]["sentence"].lower()
    assert set(info) >= {"tts", "stt", "azure", "translation", "sample"}

    # live generation: only text from the bank, never cached
    monkeypatch.setattr(app_module.speaker, "provider", "openai")
    monkeypatch.setattr(app_module.speaker, "synthesise", lambda text: (b"ID3fresh", "tts-1-hd"))
    r = client.post("/api/selfcheck/tts", json={"text": info["sample"]["word"]})
    assert r.status_code == 200 and r.data == b"ID3fresh" and r.headers["X-Made-By"] == "tts-1-hd"
    assert client.post("/api/selfcheck/tts", json={"text": "anything at all"}).status_code == 404

    # the cache list holds only words with a clip on disk
    monkeypatch.setattr(app_module.speaker, "cache_dir", app_module.Config.RECORDINGS_DIR.parent / "audio")
    word = info["sample"]["word"]
    path = app_module.speaker.cache_path(word)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"ID3")
    words = client.get("/api/selfcheck/cache").get_json()["words"]
    assert words == [{"text": word, "bytes": 3}]


def test_client_log(client, caplog):
    r = client.post("/api/client-log", json={"event": "tts_fallback", "text": "latency", "detail": "几乎没有声音"})
    assert r.status_code == 200
    assert any("tts_fallback" in m and "latency" in m for m in caplog.messages)
    assert client.post("/api/client-log", json={"event": "anything"}).status_code == 400


def test_activity_heartbeats_show_up_as_usage(client):
    import app as app_module
    assert client.post("/api/activity", json={"ago_ms": 0, "speech_ms": 2000}).status_code == 200
    assert client.post("/api/activity", data='{"ago_ms": 0}', content_type="text/plain").status_code == 200
    assert client.post("/api/activity", json={"ago_ms": "x"}).status_code == 400
    assert client.get("/api/today").get_json()["usage"]["speech_s"] == 2
    days = client.get("/api/trend").get_json()["days"]
    assert days[-1]["speech_s"] == 2 and "active_s" in days[0]
    assert client.get("/api/progress").get_json()["usage"]["speech_s"] == 2
    assert app_module.Config.USAGE_IDLE_SECONDS == 60


def test_page_is_never_cached_and_reports_its_version(client):
    import app as app_module
    r = client.get("/")
    assert r.headers["Cache-Control"] == "no-store"
    v = client.get("/api/version").get_json()["version"]
    assert f'<meta name="app-version" content="{v}">' in r.get_data(as_text=True)
    # a changed file changes the version
    import os, time
    p = app_module.Path(app_module.app.root_path) / "static" / "style.css"
    st = p.stat()
    try:
        os.utime(p, ns=(st.st_atime_ns, st.st_mtime_ns + 5_000_000_000))
        assert client.get("/api/version").get_json()["version"] != v
    finally:
        os.utime(p, ns=(st.st_atime_ns, st.st_mtime_ns))
    # static files keep their own caching
    assert client.get("/static/app.js").headers.get("Cache-Control") != "no-store"


def test_attempt_returns_the_words_to_drill(client):
    import app as app_module
    item = app_module.load_content()[1][0]
    body = {"item_id": item["id"], "score": 70, "problem_words": ["Metric", "the", "a", "metric", "drift"]}
    for engine in ("browser", "azure"):
        r = client.post("/api/attempts", json={**body, "engine": engine}).get_json()
        # small words are never drilled alone: on their own they are not said as in the sentence
        assert r["drill_words"] == ["metric", "drift"], engine


def test_abbreviations_are_never_drilled(client, monkeypatch):
    import app as app_module
    from db import drill_words, is_technical
    assert [t for t in ["MMoE", "ESMM", "SLO", "DeepFM", "P99", "PyTorch", "latency", "Latency"] if is_technical(t)] == \
        ["MMoE", "ESMM", "SLO", "DeepFM", "P99", "PyTorch"]
    assert drill_words(["mmoe", "latency", "slo"], skip={"mmoe", "slo"}) == ["latency"]
    # the content's abbreviations are known to the store, and old problem words like them drop out
    item = app_module.load_content()[1][0]          # loading the content sets not_drilled; then pretend MMoE is in it
    monkeypatch.setattr(app_module.store, "not_drilled", frozenset({"mmoe"}))
    client.post("/api/attempts", json={"item_id": item["id"], "engine": "azure", "score": 60, "problem_words": ["mmoe", "gating"]})
    words = [w for w, _ in app_module.store.problem_words()]
    assert "gating" in words and "mmoe" not in words


def test_assessment_answers_are_kept_and_measured(client, monkeypatch, tmp_path):
    import app as app_module
    import assess
    monkeypatch.setattr(app_module.Config, "RECORDINGS_DIR", tmp_path)
    monkeypatch.setattr(app_module.transcriber, "call",
                        lambda blob, mime, fn, key, model, prompt, **kw: "first we look at the goal then the metrics")
    monkeypatch.setattr(type(app_module.transcriber), "enabled", property(lambda self: True))
    d = client.get("/api/assessment").get_json()
    assert [q["id"] for q in d["questions"]] == ["design", "judgement", "experience"] and d["runs"] == []
    # the questions can be read aloud
    app_module.load_content()
    assert all(q["text"] in app_module._content_cache["speakable"] for q in assess.QUESTIONS)

    form = {"run": "2026-12-15T18:30", "question": "design", "answer_s": "95.2", "speech_s": "60",
            "pauses": "5", "long_pauses": "1", "longest_pause_s": "2.4", "listens": "2", "text_shown": "0",
            "audio": (io.BytesIO(b"webm-bytes"), "answer.webm", "audio/webm")}
    r = client.post("/api/assessment", data=form, content_type="multipart/form-data").get_json()
    a = r["answer"]
    assert r["transcribed"] and a["words"] == 9 and a["wpm"] == 9 and a["pauses_per_min"] == 5.0
    assert a["mean_run"] == 1.5 and a["long_pauses"] == 1 and not a["text_shown"]

    runs = client.get("/api/assessment").get_json()["runs"]
    assert len(runs) == 1 and runs[0]["day"] and runs[0]["answers"][0]["id"] == a["id"]
    assert client.get(f"/api/assessment/{a['id']}/audio").data == b"webm-bytes"
    assert "metrics" in client.get(f"/api/assessment/{a['id']}/transcript").get_json()["text"]

    bad = dict(form, question="nope", audio=(io.BytesIO(b"x"), "a.webm", "audio/webm"))
    assert client.post("/api/assessment", data=bad, content_type="multipart/form-data").status_code == 400


def test_next_and_recall(client, monkeypatch):
    """/api/recall-next plans a round of units; a recall try is saved and judged on the server."""
    import app as app_module
    from pathlib import Path
    monkeypatch.setattr(app_module.Config, "INTERACTION_FILE", Path(app_module.__file__).parent / "builtin" / "interaction.md")
    data = client.get("/api/items").get_json()
    assert any(i["section"] == 0 for i in data["items"])          # interaction expressions are section 0
    plan = client.get("/api/recall-next").get_json()
    # nothing read yet: new interaction expressions and the first unit's sentences, read first
    assert plan["counts"]["interaction"] == 3 and plan["counts"]["unit"] > 0
    assert all(q["kind"] == "new" for q in plan["queue"])
    first_unit = [q for q in plan["queue"] if q["part"] == "unit"]
    assert first_unit[0]["pos"] == 1 and first_unit[0]["prev"] is None
    assert first_unit[1]["prev"] == first_unit[0]["id"]

    item = first_unit[0]["id"]
    ok = client.post("/api/recall-attempts", json={"item_id": item, "hint": 2, "try_no": 1, "hits": 1,
                                                    "total": 1, "matched": True, "heard": "x", "pron": 80})
    body = ok.get_json()
    assert body["passed"] is True and body["judge"] is None      # no OpenAI key: the page's phrase check decides
    hinted = client.post("/api/recall-attempts", json={"item_id": item, "hint": 3, "try_no": 1, "hits": 1,
                                                        "total": 1, "matched": True})
    assert hinted.get_json()["passed"] is False
    assert client.post("/api/recall-attempts", json={"item_id": item, "hint": 5}).status_code == 400
    assert client.post("/api/recall-attempts", json={"item_id": "nope"}).status_code == 400
    units = {u["id"]: u for u in client.get("/api/recall-next").get_json()["units"]}
    assert units["s1"]["recalled"] == 1


def test_recall_judged_by_meaning(client, monkeypatch):
    """With the judge, a different wording passes on meaning; its corrections come back and can be read out."""
    import app as app_module
    monkeypatch.setattr(app_module.Config, "OPENAI_API_KEY", "k")
    calls = []
    def fake(prompt, key, model, timeout=20, tier=None):
        calls.append(prompt)
        return ('{"meaning": 90, "expression": 70, "corrected": "Let me clarify the requirements first.",'
                ' "tips": ["clarify 后面直接跟宾语"], "phrase_note": ""}')
    monkeypatch.setattr(app_module.judge, "call", fake)
    monkeypatch.setattr(app_module.translator, "call", lambda text, key, model: "我先澄清一下需求。")
    item = client.get("/api/items").get_json()["items"][0]
    r = client.post("/api/recall-attempts", json={"item_id": item["id"], "hint": 1, "try_no": 1, "hits": 0,
                                                   "total": 1, "matched": False, "heard": "let me clarify about requirement first"})
    body = r.get_json()
    assert body["passed"] is True and body["judge"]["meaning"] == 90
    assert "SAID: let me clarify about requirement first" in calls[0] and "CHINESE: 我先澄清一下需求。" in calls[0]
    assert client.get("/api/tts?text=Let me clarify the requirements first.").status_code != 403


def test_answer_attempt_returns_one_spoken_priority_correction(client, monkeypatch):
    import app as app_module

    monkeypatch.setattr(app_module.Config, "OPENAI_API_KEY", "test-key")
    item = app_module.bank.questions()[0]
    monkeypatch.setattr(app_module.judge, "judge_answer", lambda question, said, marks, **kw: {
        "content_ok": True,
        "overall": "Your explanation is clear.",
        "corrected": said,
        "points": [],
        "suggestions": [{
            "column": "language",
            "said": "I work on recommend system",
            "better": "I work on recommendation systems.",
            "why": "名词 recommendation 在这里用复数 systems。",
        }],
        "fixed": [],
    })
    response = client.post("/api/answer-attempts", data={
        "kind": "answer",
        "ref": item["id"],
        "try_no": "1",
        "hint": "0",
        "answer_s": "70",
        "speech_s": "65",
        "transcript": "I work on recommend system",
    })
    assert response.status_code == 200
    body = response.get_json()
    assert body["spoken_feedback"] == "One thing to work on. A more natural way to say it: I work on recommendation systems."
    assert body["spoken_feedback"] in app_module._spoken_corrections
    assert client.get("/api/tts", query_string={"text": body["spoken_feedback"]}).status_code != 403


def test_redo_gets_a_spoken_cue_on_the_marks(client, monkeypatch):
    """The second answer hears how many of the marked changes came across."""
    import app as app_module
    monkeypatch.setattr(app_module.Config, "OPENAI_API_KEY", "test-key")
    item = app_module.bank.questions()[0]
    monkeypatch.setattr(app_module.judge, "judge_answer", lambda question, said, marks, **kw: {
        "content_ok": True, "overall": "", "corrected": "", "points": [], "fixed": [],
        "suggestions": [{"column": "language", "said": "a", "better": "A better.", "why": ""},
                        {"column": "language", "said": "b", "better": "B better.", "why": ""}]})
    monkeypatch.setattr(app_module.judge, "judge_redo", lambda question, said, marks: {"fixed": [1, 0], "note": ""})
    base = {"kind": "answer", "ref": item["id"], "hint": "0", "speech_s": "65", "transcript": "x"}
    client.post("/api/answer-attempts", data={**base, "try_no": "1"})
    body = client.post("/api/answer-attempts", data={**base, "try_no": "2"}).get_json()
    assert len(body["marks"]) == 2 and body["passed"] is False
    assert body["spoken_feedback"].startswith("You fixed 1 of the 2")


def test_practice_bank_exposes_topic_and_practice_type_dimensions(client):
    bank = client.get("/api/practice-bank").get_json()
    assert bank["topics"] == [
        "Behavioural", "Recommendation Systems", "ML System Design",
        "ML/AI Fundamentals", "Project Deep Dive",
    ]
    assert bank["practice_types"] == ["Part 1 Quick Questions", "Part 2 Full Answer"]
    assert bank["quick_groups"]
    assert all(g["practice_type"] == "Part 1 Quick Questions" for g in bank["quick_groups"])
    assert all(q["topic"] == g["topic"] for g in bank["quick_groups"] for q in g["questions"])
    assert all(q["practice_type"] == "Part 2 Full Answer" for q in bank["full_questions"])
    assert all(q["topic"] in bank["topics"] for q in bank["full_questions"])


def test_practice_bank_filters_by_both_dimensions(client):
    response = client.get("/api/practice-bank?topic=Behavioural&practice_type=Part%202%20Full%20Answer")
    assert response.status_code == 200
    bank = response.get_json()
    assert bank["quick_groups"] == []
    assert bank["full_questions"]
    assert all(q["topic"] == "Behavioural" for q in bank["full_questions"])

    invalid = client.get("/api/practice-bank?topic=Not%20A%20Topic")
    assert invalid.status_code == 400


def test_question_bank_parser_assigns_explicit_topics():
    import questions

    design = """## q-rank
- 主题：Recommendation Systems
- 问题：How would you design a ranking system?
- 要点：
  1. retrieval
  2. ranking
  3. evaluation
"""
    parsed, problems = questions.parse_design(design)
    assert not problems
    assert parsed[0]["topic"] == "Recommendation Systems"
    assert parsed[0]["practice_type"] == "Part 2 Full Answer"

    quick = questions.parse_quick("""## Recommendation basics
- qq-01 Question one?
- qq-02 Question two?
- qq-03 Question three?
- qq-04 Question four?
""")
    assert quick[0]["topic"] == "Recommendation Systems"
    assert all(q["practice_type"] == "Part 1 Quick Questions" for q in quick[0]["questions"])


def test_home_reports_only_saved_evidence(client, monkeypatch):
    """Nothing practised yet: no level, nothing learned, no improvement; a recommendation from the bank."""
    import app as app_module
    body = client.get("/api/home").get_json()
    assert body["level"]["ready"] is False and body["level"]["target"] == "C1"
    assert body["bank"]["learned"] == 0 and body["bank"]["total"] > 0
    assert body["improvement"] is None and body["last_practice"] is None
    assert [t["topic"] for t in body["topics"]] == list(app_module.questions_mod.TOPICS)
    assert body["recommendation"]["part"] == "new"

    # three judged first answers with CEFR scores: an estimate appears
    monkeypatch.setattr(app_module.Config, "OPENAI_API_KEY", "test-key")
    q = app_module.bank.questions()
    seen = {}
    def fake(question, said, marks, **kw):
        seen["metrics"] = kw.get("metrics")
        return {"content_ok": True, "overall": "", "corrected": "", "points": [], "fixed": [], "suggestions": [],
                "cefr": {"fluency": 80, "coherence": 76, "vocabulary": 78, "grammar": 74}}
    monkeypatch.setattr(app_module.judge, "judge_answer", fake)
    for item in q[:3]:
        client.post("/api/answer-attempts", data={"kind": "answer", "ref": item["id"], "try_no": "1", "hint": "0",
                                                  "speech_s": "70", "long_pauses": "2", "transcript": "an answer"})
    assert seen["metrics"]["long_pauses"] == 2
    level = client.get("/api/home").get_json()["level"]
    assert level["ready"] and level["score"] == 77 and level["level"] == "C1" and level["to_target"] == 0


def test_quick_answers_feed_the_level(client, monkeypatch):
    """A Part 1 group's answers carry CEFR scores; the group counts once in the estimate."""
    import app as app_module
    monkeypatch.setattr(app_module.Config, "OPENAI_API_KEY", "test-key")
    seen = []
    def fake(q, said, marks=(), metrics=None):
        seen.append(metrics)
        return {"content_ok": True, "content_note": "", "overall": "", "corrected": said, "suggestions": [], "fixed": [],
                "cefr": {"fluency": 70, "coherence": 66, "vocabulary": 68, "grammar": 64}}
    monkeypatch.setattr(app_module.judge, "judge_quick", fake)
    groups = app_module.quick_bank.groups()
    for g in groups[:3]:
        for q in g["questions"]:
            r = client.post("/api/answer-attempts", data={"kind": "quick", "ref": q["id"], "try_no": "1", "hint": "0",
                                                          "speech_s": "8", "reaction_s": "1.2", "transcript": "short answer"})
            assert r.get_json()["judge"]["cefr"]["fluency"] == 70
    assert seen[0]["reaction_s"] == 1.2
    level = client.get("/api/home").get_json()["level"]
    assert level["ready"] and level["answers"] == 3 and level["score"] == 67 and level["level"] == "B2"
    assert level["parts"]["quick"]["results"] == 3 and "full" not in level["parts"]


def test_scoring_an_earlier_answer_leaves_its_verdict_and_schedule(client, monkeypatch):
    import app as app_module
    monkeypatch.setattr(app_module.Config, "OPENAI_API_KEY", "test-key")
    item = app_module.bank.questions()[0]
    # an answer judged before CEFR scoring existed: a verdict without "cefr"
    monkeypatch.setattr(app_module.judge, "judge_answer", lambda q, said, marks, **kw: {
        "content_ok": True, "overall": "", "corrected": "", "points": [], "fixed": [], "suggestions": []})
    client.post("/api/answer-attempts", data={"kind": "answer", "ref": item["id"], "try_no": "1", "hint": "0",
                                              "speech_s": "70", "transcript": "an earlier answer"})
    rows_before = app_module.store.answer_rows("answer")
    sched_before = app_module.answer_schedule(rows_before, app_module.store.today())
    todo = client.get("/api/level/unscored").get_json()
    assert todo["items"] == [{"source": "answer", "id": rows_before[0]["id"]}]
    seen = {}
    def fake_cefr(text, said, metrics=None):
        seen.update(text=text, said=said, metrics=metrics)
        return {"fluency": 62, "coherence": 66, "vocabulary": 70, "grammar": 58}
    monkeypatch.setattr(app_module.judge, "judge_cefr", fake_cefr)
    r = client.post("/api/level/score", json=todo["items"][0])
    assert r.status_code == 200 and r.get_json()["cefr"]["grammar"] == 58
    assert seen["text"] == item["text"] and seen["said"] == "an earlier answer" and seen["metrics"]["speech_s"] == 70
    rows_after = app_module.store.answer_rows("answer")
    assert rows_after[0]["verdict"] == rows_before[0]["verdict"]
    assert app_module.answer_schedule(rows_after, app_module.store.today()) == sched_before
    assert client.get("/api/level/unscored").get_json()["items"] == []
    assert client.post("/api/level/score", json={"source": "nope", "id": 1}).status_code == 400
    home = client.get("/api/home").get_json()["level"]
    assert home["answers"] == 1 and home["unscored"] == 0


def test_baseline_answer_is_scored_when_saved(client, monkeypatch):
    import app as app_module, io
    monkeypatch.setattr(app_module.Config, "OPENAI_API_KEY", "test-key")
    monkeypatch.setattr(app_module.transcriber, "transcribe", lambda *a, **k: "my baseline answer")
    monkeypatch.setattr(app_module.judge, "judge_cefr", lambda text, said, metrics=None:
                        {"fluency": 61, "coherence": 63, "vocabulary": 65, "grammar": 59})
    q = app_module.assess.QUESTIONS[0]["id"]
    r = client.post("/api/assessment", data={"run": "2026-12-18T21:00:00", "question": q, "speech_s": "90",
                                              "audio": (io.BytesIO(b"webm-bytes"), "a.webm", "audio/webm")},
                    content_type="multipart/form-data")
    assert r.status_code == 200
    level = client.get("/api/home").get_json()["level"]
    assert level["parts"]["test"]["score"] == 62
