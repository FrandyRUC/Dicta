"""One daily line (docs/UNITS.md, part 6): cards as Part 2 questions, progress per
kind of question, recent retests, and the repair step's endpoints."""
import importlib
import json

import pytest

from db import answer_overview, answer_schedule, quick_progress, recent_retests
from judge import answer_prompt, redo_prompt
from questions import Bank, QuickBank, card_question, hint

CARDS = """## 07b Ranking stage
- 幻灯片：07
- 讲哪部分：Three-tower（中栏）
- 要点：
  1. Three towers: user, item and context.
  2. Scores combined for several objectives.
  3. Trained on watch time and likes.
"""


def row(ref, day, try_no=1, content_ok=True, fixed=(), marks=("a",)):
    verdict = json.dumps({"content_ok": content_ok, "fixed": list(fixed),
                          "suggestions": [{"said": m, "better": m.upper()} for m in marks]})
    return {"ref": ref, "day": day, "try_no": try_no, "verdict": verdict, "speech_s": 70.0}


class FakeDeck:
    problems = []

    def cards(self):
        return [{"id": "07b", "title": "Ranking stage", "slide": "07", "focus": "Three-tower",
                 "points": ["P1.", "P2.", "P3."], "image": "x.png"}]


def test_a_card_is_a_part2_question_after_the_files(tmp_path):
    (tmp_path / "bq.md").write_text("- bq-01 Tell me about yourself.\n", encoding="utf-8")
    bank = Bank(tmp_path / "bq.md", tmp_path / "none.md", FakeDeck())
    qs = bank.questions()
    assert [q["id"] for q in qs] == ["bq-01", "card-07b"]
    card = bank.get("card-07b")
    assert card["kind"] == "card" and card["card"] == "07b" and card["points"] == ["P1.", "P2.", "P3."]
    assert "image" not in card and hint(card) == ["P1.", "P2.", "P3."]
    assert card["text"] in bank.texts()


def test_a_card_is_judged_as_a_design_question_about_its_part():
    q = card_question(FakeDeck().cards()[0])
    prompt = answer_prompt(q, [], "we use three towers")
    assert prompt.startswith("KIND: design\n") and "Ranking stage — Three-tower" in prompt and "1. P1." in prompt
    assert "Ranking stage — Three-tower" in redo_prompt(q, [{"said": "a", "better": "A"}], "said")


def test_answer_overview_per_kind():
    qs = [{"id": "bq-1", "kind": "behavioural"}, {"id": "bq-2", "kind": "behavioural"}, {"id": "card-1", "kind": "card"}]
    rows = [row("bq-1", "2026-12-01"),                                            # due on the 4th
            row("card-1", "2026-12-01"), row("card-1", "2026-12-04", fixed=[1]),  # stage 2, due in 2 weeks
            row("card-1", "2026-12-18", fixed=[1])]                               # learned
    sched = answer_schedule(rows, "2026-12-20")
    assert answer_overview(qs, sched, "2026-12-20") == {
        "behavioural": {"learned": 0, "started": 1, "due": 1, "total": 2},
        "card": {"learned": 1, "started": 1, "due": 0, "total": 1}}


def test_recent_retests_newest_first_and_only_checked_ones():
    rows = [row("q", "2026-12-01"), row("q", "2026-12-01", try_no=2, fixed=[1]),
            row("q", "2026-12-04", fixed=[1, 0]), row("r", "2026-12-05", fixed=[1], content_ok=False)]
    assert recent_retests(rows) == [
        {"ref": "r", "day": "2026-12-05", "fixed": 1, "of": 1, "content_ok": False},
        {"ref": "q", "day": "2026-12-04", "fixed": 1, "of": 2, "content_ok": True}]


def test_quick_progress_counts_groups():
    groups = QuickBank("builtin/quick.md").groups()
    rows = [{"ref": q["id"], "day": "2026-12-01", "try_no": 1,
             "verdict": json.dumps({"content_ok": True, "fixed": [], "suggestions": []})}
            for q in groups[0]["questions"]]
    assert quick_progress(groups, rows, "2026-12-02") == {"learned": 0, "started": 1, "total": 8}


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("DATABASE", str(tmp_path / "t.db"))
    monkeypatch.setenv("RECORDINGS_DIR", str(tmp_path / "rec"))
    monkeypatch.setenv("AUDIO_DIR", str(tmp_path / "audio"))
    (tmp_path / "cards" / "slides").mkdir(parents=True)
    (tmp_path / "cards" / "slides" / "07.png").write_bytes(b"\x89PNG fake")
    (tmp_path / "cards" / "cards.md").write_text(CARDS, encoding="utf-8")
    monkeypatch.setenv("CARDS_DIR", str(tmp_path / "cards"))
    monkeypatch.setenv("QUESTIONS_FILE", str(tmp_path / "none.md"))
    monkeypatch.delenv("DICTA_PASSWORD", raising=False)
    monkeypatch.delenv("AZURE_SPEECH_KEY", raising=False)
    monkeypatch.setenv("OPENAI_API_KEY", "")
    import config
    import app as app_module
    importlib.reload(config)
    importlib.reload(app_module)
    app_module.app.config["TESTING"] = True
    return app_module, app_module.app.test_client()


def test_next_holds_only_part1_and_part2(client):
    _, c = client
    n = c.get("/api/next").get_json()
    assert set(n) == {"answer", "answer_progress", "quick", "quick_progress", "day", "done"}
    assert [q["kind"] for q in n["answer"]] == ["behavioural", "card", "behavioural"]
    assert n["answer"][1]["slide_url"] == "/api/cards/07b/slide"
    assert n["quick_progress"] == {"learned": 0, "started": 0, "total": 8}


def test_answer_progress_page(client):
    _, c = client
    p = c.get("/api/answer-progress").get_json()
    assert p["answer"]["card"] == {"learned": 0, "started": 0, "due": 0, "total": 1}
    assert p["answer"]["behavioural"]["total"] == 12
    assert p["retests"] == [] and p["quick"]["total"] == 8 and "usage" in p and "streak" in p


def test_recall_next_keeps_the_sentence_rounds(client):
    _, c = client
    r = c.get("/api/recall-next").get_json()
    assert "queue" in r and "units" in r and "counts" in r


def test_repair_endpoints_only_take_sentences_the_judge_gave(client, monkeypatch):
    app_module, c = client
    better = "we combine their scores for several objectives"
    assert c.post("/api/repair/chinese", json={"text": better}).status_code == 400
    assert c.post("/api/repair/judge", json={"target": better, "said": "x"}).status_code == 400
    app_module._spoken_corrections.add(better)
    # no OpenAI: no translation and no judge, said plainly
    assert c.post("/api/repair/chinese", json={"text": better}).status_code == 404
    assert c.post("/api/repair/judge", json={"target": better, "said": "x"}).status_code == 404
    monkeypatch.setattr(app_module.translator, "translate", lambda text: "我们把分数合起来。")
    monkeypatch.setattr(app_module.translator.config, "OPENAI_API_KEY", "k")
    assert c.post("/api/repair/chinese", json={"text": better}).get_json() == {"zh": "我们把分数合起来。"}
    monkeypatch.setattr(app_module.judge, "judge", lambda target, zh, phrases, said: {
        "meaning": 90, "passed_meaning": True, "expression": 70, "corrected": "we combine their scores", "tips": []})
    out = c.post("/api/repair/judge", json={"target": better, "chinese": "我们把分数合起来。", "said": "we combine there scores"}).get_json()
    assert out["passed_meaning"] is True
    assert app_module.can_speak("we combine their scores")      # the corrected version can be listened to
    assert c.post("/api/repair/judge", json={"target": better, "said": ""}).status_code == 400
