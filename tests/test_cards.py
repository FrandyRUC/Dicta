import importlib
import io
import json

import pytest

from cards import Deck, parse_cards, public
from db import answer_from_rows, answer_passed, plan_talk
from judge import JudgeError, parse_talk_reply

CARDS = """---
title: test
---

# 第 3 关卡片

Some notes before the first card are ignored.

## 05a Online · the funnel

- 幻灯片：05
- 讲哪部分：The funnel（上半部分）
- 要点：
  1. First point.
  2. Second point.
  3. Third point.

## 04 System architecture

- 幻灯片: 04
- 讲哪部分：整页
- 要点：
  1. One.
  2. Two.
  3. Three.

## 06 Only two points

- 幻灯片：06
- 要点：
  1. One.
  2. Two.

## 05a A duplicate id

- 幻灯片：05
- 要点：
  1. One.
  2. Two.
  3. Three.
"""


def test_parse_cards():
    cards, problems = parse_cards(CARDS)
    assert [c["id"] for c in cards] == ["05a", "04"]
    assert cards[0] == {"id": "05a", "title": "Online · the funnel", "slide": "05",
                        "focus": "The funnel（上半部分）", "points": ["First point.", "Second point.", "Third point."]}
    assert cards[1]["focus"] == ""           # "整页": the whole slide
    assert len(problems) == 2 and problems[0].startswith("06") and problems[1].startswith("05a")


def make_deck(folder, text=CARDS, slides=("04", "05")):
    (folder / "slides").mkdir(parents=True, exist_ok=True)
    (folder / "cards.md").write_text(text, encoding="utf-8")
    for s in slides:
        (folder / "slides" / f"{s}.png").write_bytes(b"\x89PNG fake")


def test_deck_needs_the_image(tmp_path):
    make_deck(tmp_path, slides=("05",))
    deck = Deck(tmp_path)
    assert [c["id"] for c in deck.cards()] == ["05a"]
    assert any("04" in p for p in deck.problems)
    assert "image" not in public(deck.get("05a"))
    assert Deck(tmp_path / "missing").cards() == []


def row(ref, day, passed):
    return {"ref": ref, "day": day, "passed": passed}


def test_plan_talk_review_first_then_deck_order():
    cards = [{"id": i} for i in ("a", "b", "c", "d")]
    stats = answer_from_rows([
        row("b", "2026-12-15", 0),           # missed earlier: due
        row("a", "2026-12-16", 1),           # passed: never again
        row("c", "2026-12-17", 0),           # tried today: not again today
    ])
    picked = plan_talk(cards, stats, "2026-12-17")
    assert [(c["id"], part) for c, part in picked] == [("b", "review"), ("d", "new")]


def test_unjudged_try_is_not_a_review():
    stats = answer_from_rows([row("a", "2026-12-15", None)])
    picked = plan_talk([{"id": "a"}, {"id": "b"}], stats, "2026-12-17", n=1)
    assert [(c["id"], part) for c, part in picked] == [("a", "new")]


@pytest.mark.parametrize("try_no,hint,ok,speech,expected", [
    (1, 0, True, 25, True), (1, 0, True, 19, False), (2, 0, True, 30, False),
    (1, 1, True, 30, False), (1, 0, False, 30, False), (1, 0, True, None, False),
])
def test_answer_passed(try_no, hint, ok, speech, expected):
    assert answer_passed(try_no, hint, ok, speech, 20) is expected


def test_parse_talk_reply():
    out = parse_talk_reply('```json\n{"points": [true, "false", 1], "content_note": "讲到了漏斗",'
                           ' "suggestions": [{"column": "language", "said": "it filter", "better": "it filters", "why": "三单"},'
                           ' {"column": "content", "said": "x", "better": "Ranking optimizes for precision.", "why": ""},'
                           ' {"column": "language", "better": "extra"}]}\n```', 3)
    assert out["points"] == [1, 0, 1]
    assert out["suggestions"][0] == {"column": "language", "said": "it filter", "better": "it filters", "why": "三单"}
    assert out["suggestions"][1]["said"] == ""          # content suggestions quote nothing
    assert len(out["suggestions"]) == 2


@pytest.mark.parametrize("bad", ['{"points": [true]}', "no json", '{"suggestions": []}'])
def test_parse_talk_reply_refuses(bad):
    with pytest.raises(JudgeError):
        parse_talk_reply(bad, 3)


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("DATABASE", str(tmp_path / "t.db"))
    monkeypatch.setenv("RECORDINGS_DIR", str(tmp_path / "rec"))
    monkeypatch.setenv("INTERACTION_FILE", str(tmp_path / "none.md"))
    monkeypatch.setenv("CARDS_DIR", str(tmp_path / "cards"))
    monkeypatch.delenv("DICTA_PASSWORD", raising=False)
    monkeypatch.delenv("AZURE_SPEECH_KEY", raising=False)
    monkeypatch.setenv("OPENAI_API_KEY", "")
    make_deck(tmp_path / "cards")
    import config
    import app as app_module
    importlib.reload(config)
    importlib.reload(app_module)
    app_module.app.config["TESTING"] = True
    return app_module, app_module.app.test_client()


def post_talk(c, **fields):
    data = {"kind": "talk", "ref": "05a", "try_no": "1", "hint": "0", "answer_s": "31.0", "speech_s": "26.5",
            "pauses": "3", "long_pauses": "0", "longest_pause_s": "1.2",
            "audio": (io.BytesIO(b"fake webm"), "talk.webm", "audio/webm")}
    data.update(fields)
    return c.post("/api/answer-attempts", data=data, content_type="multipart/form-data")


def test_cards_are_part2_questions_and_the_slide_is_served(client):
    """Slide cards are offered as Part 2 questions (docs/UNITS.md, section 45)."""
    _, c = client
    n = c.get("/api/next").get_json()
    cards = [q for q in n["answer"] if q["kind"] == "card"]
    assert cards and cards[0]["id"].startswith("card-") and cards[0]["card"] in ("05a", "04")
    assert cards[0]["points"][0] == "First point." and "image" not in cards[0]
    assert cards[0]["slide_url"].endswith(f"/api/cards/{cards[0]['card']}/slide")
    assert cards[0]["hint"] == cards[0]["points"]
    assert "talk" not in n and "queue" not in n
    assert c.get("/api/cards/05a/slide").data == b"\x89PNG fake"
    assert c.get("/api/cards/nope/slide").status_code == 404


def test_talk_without_a_judge_is_practice(client):
    app_module, c = client
    r = post_talk(c, transcript="The funnel goes from retrieval to rerank.").get_json()
    assert r["passed"] is None and r["error"]
    row = app_module.store.answer_rows("talk")[0]
    assert row["passed"] is None and row["filename"].endswith(".webm") and row["words"] == 7


def test_talk_judged_pass_and_fail(client, monkeypatch):
    app_module, c = client
    monkeypatch.setattr(app_module.judge.config, "OPENAI_API_KEY", "k")
    verdict = {"points": [1, 1, 0], "content_note": "ok", "suggestions": []}
    monkeypatch.setattr(app_module.judge, "judge_talk", lambda card, said: dict(verdict))
    r = post_talk(c, transcript="said").get_json()
    assert r["passed"] is True and r["judge"]["points"] == [1, 1, 0]
    # too short: not a pass even with the points
    assert post_talk(c, ref="04", transcript="said", speech_s="12").get_json()["passed"] is False
    rows = app_module.store.answer_rows("talk")
    assert json.loads(rows[0]["points"]) == [1, 1, 0] and rows[1]["passed"] == 0


def test_talk_validation(client):
    _, c = client
    assert post_talk(c, ref="nope").status_code == 400
    assert post_talk(c, kind="answer").status_code == 400
    assert post_talk(c, try_no="3").status_code == 400
    assert post_talk(c, speech_s="-1").status_code == 400
