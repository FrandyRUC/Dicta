"""Level 4 as a single-question loop (docs/UNITS.md, parts 3 and 4)."""
import importlib
import io
import json
from datetime import datetime
from zoneinfo import ZoneInfo

import pytest

from db import answer_marks, answer_progress, answer_schedule, plan_answers, plan_quick_groups
from judge import JudgeError, parse_answer_reply, parse_redo_reply
from questions import Bank, QuickBank, hint, parse_behavioural, parse_design, parse_quick

DESIGN = """# System design questions

## q-s1
- 问题：How would you design the ranking stage of a video feed?
- 要点：
  1. Optimise for several objectives at once.
  2. Keep online latency within budget.
  3. Evaluate offline, then with an A/B test.

## q-s2
- 问题：Two points only.
- 要点：
  1. One.
  2. Two.
"""


def test_parse_questions():
    bq, problems = parse_behavioural("intro\n- bq-01 Tell me about yourself.\n- bq-01 Again.\n- bad id! Nope\n")
    assert bq == [{"id": "bq-01", "kind": "behavioural", "practice_type": "Part 2 Full Answer",
                   "topic": "Behavioural", "text": "Tell me about yourself.", "points": []}]
    assert len(problems) == 1
    design, problems = parse_design(DESIGN)
    assert [q["id"] for q in design] == ["q-s1"] and len(design[0]["points"]) == 3
    assert problems and problems[0].startswith("q-s2")
    assert hint(design[0]) == design[0]["points"] and hint(bq[0]) == ["Situation → what I did → result"]


def test_bank_reads_both_and_skips_a_missing_file(tmp_path):
    (tmp_path / "bq.md").write_text("- bq-01 Tell me about yourself.\n", encoding="utf-8")
    (tmp_path / "q.md").write_text(DESIGN, encoding="utf-8")
    bank = Bank(tmp_path / "bq.md", tmp_path / "q.md")
    assert [q["id"] for q in bank.questions()] == ["bq-01", "q-s1"]
    assert "Tell me about yourself." in bank.texts()
    assert [q["id"] for q in Bank(tmp_path / "bq.md", tmp_path / "none.md").questions()] == ["bq-01"]


def test_the_builtin_behavioural_questions_parse():
    bank = Bank("builtin/behavioural.md", "nowhere.md")
    assert len(bank.questions()) == 12 and not bank.problems


def test_builtin_quick_questions_are_four_question_topic_groups():
    groups = QuickBank("builtin/quick.md").groups()
    assert len(groups) == 8
    assert all(len(g["questions"]) == 4 for g in groups)
    assert groups[0]["questions"][0]["id"] == "qq-01"
    assert len(parse_quick("## Topic\n- qq-01 One?\n- qq-02 Two?\n- qq-03 Three?\n- qq-04 Four?")) == 1


def row(ref, day, try_no=1, content_ok=True, fixed=(), marks=("a",), speech_s=70.0, judged=True):
    verdict = None
    if judged:
        verdict = json.dumps({"content_ok": content_ok, "fixed": list(fixed),
                              "suggestions": [{"said": m, "better": m.upper()} for m in marks]})
    return {"ref": ref, "day": day, "try_no": try_no, "verdict": verdict, "speech_s": speech_s}


def test_schedule_retest_in_3_days_then_2_weeks_then_learned():
    rows = [row("q", "2026-12-01"), row("q", "2026-12-01", try_no=2)]
    s = answer_schedule(rows, "2026-12-02")["q"]
    assert (s["stage"], s["due"], s["last_ok"], s["learned"]) == (1, "2026-12-04", None, False)
    assert s["marks"] == [{"said": "a", "better": "A"}]
    rows.append(row("q", "2026-12-04", fixed=[1]))
    s = answer_schedule(rows, "2026-12-04")["q"]
    assert (s["stage"], s["due"], s["last_ok"], s["tried_today"]) == (2, "2026-12-18", True, True)
    rows.append(row("q", "2026-12-18", fixed=[1]))
    assert answer_schedule(rows, "2026-12-18")["q"]["learned"] is True


def test_schedule_a_retest_that_misses_starts_over():
    rows = [row("q", "2026-12-01"), row("q", "2026-12-04", fixed=[0])]
    s = answer_schedule(rows, "2026-12-05")["q"]
    assert (s["stage"], s["due"], s["last_ok"]) == (1, "2026-12-07", False)
    # the content not right is a miss too, even with the marks fixed
    rows = [row("q", "2026-12-01"), row("q", "2026-12-04", fixed=[1], content_ok=False)]
    assert answer_schedule(rows, "2026-12-05")["q"]["stage"] == 1


def test_schedule_ignores_unjudged_and_second_tries():
    rows = [row("q", "2026-12-01", judged=False), row("q", "2026-12-01", try_no=2)]
    s = answer_schedule(rows, "2026-12-01")["q"]
    assert s["stage"] == 0 and s["tried_today"]


def test_plan_answers_retests_first_then_new_taking_turns():
    qs = [{"id": i, "kind": k} for i, k in
          [("bq-1", "behavioural"), ("bq-2", "behavioural"), ("bq-3", "behavioural"), ("d-1", "design"), ("d-2", "design")]]
    rows = [row("bq-1", "2026-12-01"),                                 # due on the 4th
            row("bq-2", "2026-12-01"), row("bq-2", "2026-12-04", fixed=[0]),   # missed: due on the 7th
            row("d-1", "2026-12-08")]                                  # tried today
    sched = answer_schedule(rows, "2026-12-08")
    picked = plan_answers(qs, sched, "2026-12-08", n=4)
    # the missed retest first, then the other due one, then new ones: design has fewer started
    assert [(q["id"], part) for q, part in picked] == [("bq-2", "retest"), ("bq-1", "retest"),
                                                       ("d-2", "new"), ("bq-3", "new")]
    assert answer_progress(qs, sched) == {"learned": 0, "started": 3, "total": 5}


def test_plan_quick_groups_as_a_unit_and_retest_after_three_days():
    groups = QuickBank("builtin/quick.md").groups()
    rows = []
    for q in groups[0]["questions"]:
        rows.append({"ref": q["id"], "day": "2026-12-01", "try_no": 1,
                     "verdict": json.dumps({"content_ok": True, "fixed": [], "suggestions": []})})
    picked = plan_quick_groups(groups, rows, "2026-12-04")
    assert len(picked) == 4 and {q["group"] for q in picked} == {groups[0]["id"]}
    assert {q["part"] for q in picked} == {"retest"}


def test_answer_marks_for_a_redo_and_a_retest():
    rows = [row("q", "2026-12-01", marks=("old",), speech_s=80), row("q", "2026-12-04", marks=("new",), speech_s=65)]
    assert answer_marks(rows, "q", "2026-12-04", redo=True) == ([{"said": "new", "better": "NEW"}], 65)
    assert answer_marks(rows, "q", "2026-12-04", redo=False) == ([{"said": "old", "better": "OLD"}], 80)
    assert answer_marks(rows, "other", "2026-12-04", redo=False) == ([], None)


def test_parse_answer_reply():
    out = parse_answer_reply('```json\n{"content_ok": "true", "points": [true, false, 1], "content_note": "答到了",'
                             ' "suggestions": [{"said": "we use", "better": "we used", "why": "过去时"}, {"better": "x"},'
                             ' {"better": "y"}], "fixed": [true]}\n```', 3, 1)
    assert out["content_ok"] is True and out["points"] == [1, 0, 1] and out["fixed"] == [1]
    assert len(out["suggestions"]) == 2 and out["suggestions"][0]["column"] == "language"
    assert out["overall"] == "" and out["corrected"] == ""        # optional: missing is fine
    full = parse_answer_reply('{"content_ok": true, "overall": "时态要统一", "corrected": "We used a two-tower model."}', 0, 0)
    assert (full["overall"], full["corrected"]) == ("时态要统一", "We used a two-tower model.")
    assert parse_answer_reply('{"content_ok": false, "suggestions": []}', 0, 0)["points"] == []
    assert parse_redo_reply('{"fixed": [false, true], "note": "改了一处"}', 2) == {"fixed": [0, 1], "note": "改了一处"}


@pytest.mark.parametrize("bad,n_points,n_marks", [
    ('{"suggestions": []}', 0, 0),                     # no content_ok
    ('{"content_ok": true, "points": [true]}', 3, 0),  # points of the wrong length
    ('{"content_ok": true, "fixed": []}', 0, 2),       # marks not checked
])
def test_parse_answer_reply_refuses(bad, n_points, n_marks):
    with pytest.raises(JudgeError):
        parse_answer_reply(bad, n_points, n_marks)


# ---------- the endpoint ----------

@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("DATABASE", str(tmp_path / "t.db"))
    monkeypatch.setenv("RECORDINGS_DIR", str(tmp_path / "rec"))
    monkeypatch.setenv("INTERACTION_FILE", str(tmp_path / "none.md"))
    monkeypatch.setenv("CARDS_DIR", str(tmp_path / "cards"))
    monkeypatch.setenv("QUESTIONS_FILE", str(tmp_path / "q.md"))
    (tmp_path / "q.md").write_text(DESIGN, encoding="utf-8")
    monkeypatch.delenv("DICTA_PASSWORD", raising=False)
    monkeypatch.delenv("AZURE_SPEECH_KEY", raising=False)
    monkeypatch.setenv("OPENAI_API_KEY", "")
    import config
    import app as app_module
    importlib.reload(config)
    importlib.reload(app_module)
    app_module.app.config["TESTING"] = True
    return app_module, app_module.app.test_client()


def post(c, **fields):
    data = {"kind": "answer", "ref": "bq-01", "try_no": "1", "hint": "0", "listens": "2", "text_shown": "0",
            "answer_s": "80.0", "speech_s": "72.5", "pauses": "6", "long_pauses": "1", "longest_pause_s": "2.4",
            "transcript": "I am a machine learning engineer.",
            "audio": (io.BytesIO(b"fake webm"), "answer.webm", "audio/webm")}
    data.update(fields)
    return c.post("/api/answer-attempts", data=data, content_type="multipart/form-data")


def on_day(app_module, monkeypatch, day):
    tz = ZoneInfo("America/Vancouver")
    monkeypatch.setattr(app_module.store, "now", lambda: datetime.fromisoformat(day + "T10:00:00").replace(tzinfo=tz))


def test_next_offers_questions(client):
    _, c = client
    n = c.get("/api/next").get_json()
    # nothing started yet: the two kinds take turns, behavioural first (a tie goes by name)
    assert [q["id"] for q in n["answer"]] == ["bq-01", "q-s1", "bq-02"]
    assert n["answer"][1]["hint"][0].startswith("Optimise") and n["answer"][0]["hint"] == ["Situation → what I did → result"]
    assert n["answer_progress"] == {"learned": 0, "started": 0, "total": 13}
    # the question may be read out
    app_module, _ = client
    assert app_module.can_speak("Tell me about yourself.")
    assert n["quick"]["title"] == "Recommendation basics"
    assert len(n["quick"]["questions"]) == 4 and len(n["quick"]["options"]) == 3


def test_quick_attempt_records_reaction_time_and_feedback(client, monkeypatch):
    app_module, c = client
    monkeypatch.setattr(app_module.judge.config, "OPENAI_API_KEY", "k")
    monkeypatch.setattr(app_module.judge, "judge_quick", lambda q, said, marks=(), **kw: {
        "content_ok": True, "content_note": "答到了", "overall": "表达清楚", "corrected": "The model ranks candidates.",
        "points": [], "fixed": [1] * len(marks),
        "suggestions": [{"said": "rank the item", "better": "ranks the item", "why": "主谓一致"}],
    })
    r = post(c, kind="quick", ref="qq-01", reaction_s="1.35", answer_s="15", speech_s="12",
             transcript="The ranking model orders the candidates by relevance.").get_json()
    assert r["judge"]["content_ok"] is True
    assert app_module.can_speak("ranks the item")
    assert app_module.can_speak("The model ranks candidates.")
    rows = app_module.store.answer_rows("quick")
    assert rows[0]["reaction_s"] == 1.35 and rows[0]["ref"] == "qq-01"


def test_quick_retest_focus_is_limited_to_two_marks_for_the_group(client, monkeypatch):
    app_module, _ = client
    on_day(app_module, monkeypatch, "2026-12-01")
    qs = QuickBank("builtin/quick.md").groups()[0]["questions"]
    for index, q in enumerate(qs):
        suggestions = ([{"said": "we use", "better": "we used"}, {"said": "is good", "better": "works well"}]
                       if index == 0 else ([{"said": "use model", "better": "use a model"}] if index == 1 else []))
        app_module.store.add_answer(kind="quick", ref=q["id"], try_no=1, hint=0, completed=1,
            verdict=json.dumps({"content_ok": True, "fixed": [], "suggestions": suggestions}), passed=1)
    on_day(app_module, monkeypatch, "2026-12-04")
    assert len(app_module.quick_marks("qq-01", redo=False)) == 2
    assert app_module.quick_marks("qq-02", redo=False) == []


def test_the_loop_answer_redo_retest(client, monkeypatch):
    app_module, c = client
    monkeypatch.setattr(app_module.judge.config, "OPENAI_API_KEY", "k")
    seen = {}

    def judge_answer(q, said, marks=(), metrics=None):
        seen["answer_marks"] = list(marks)
        return {"content_ok": True, "points": [], "fixed": [1] * len(marks), "content_note": "答到了",
                "overall": "整体清楚", "corrected": "We used it.",
                "suggestions": [{"column": "language", "said": "we use", "better": "we used", "why": "过去时"}]}

    def judge_redo(q, said, marks):
        seen["redo_marks"] = list(marks)
        return {"fixed": [1], "note": "改过来了"}

    monkeypatch.setattr(app_module.judge, "judge_answer", judge_answer)
    monkeypatch.setattr(app_module.judge, "judge_redo", judge_redo)
    on_day(app_module, monkeypatch, "2026-12-01")
    r = post(c).get_json()
    assert r["passed"] is True and r["marks"] == [] and seen["answer_marks"] == []
    assert app_module.can_speak("we used")            # the better version can be listened to
    assert app_module.can_speak("We used it.")        # and the whole corrected answer
    r = post(c, try_no="2", speech_s="65").get_json()
    assert r["passed"] is False and r["judge"]["fixed"] == [1] and r["first_speech_s"] == 72.5
    assert seen["redo_marks"] == [{"said": "we use", "better": "we used"}]
    rows = app_module.store.answer_rows("answer")
    assert [r["try_no"] for r in rows] == [1, 2] and rows[0]["listens"] == 2 and rows[0]["text_shown"] == 0
    # not offered again today; back in 3 days as a retest, checking last time's marks
    assert "bq-01" not in [q["id"] for q in c.get("/api/next").get_json()["answer"]]
    on_day(app_module, monkeypatch, "2026-12-04")
    first = c.get("/api/next").get_json()["answer"][0]
    assert (first["id"], first["part"], first["stage"]) == ("bq-01", "retest", 1)
    r = post(c).get_json()
    assert r["marks"] == [{"said": "we use", "better": "we used"}] and r["judge"]["fixed"] == [1]
    sched = answer_schedule(app_module.store.answer_rows("answer"), "2026-12-04")["bq-01"]
    assert (sched["stage"], sched["due"]) == (2, "2026-12-18")


def test_answer_without_a_judge_is_practice(client):
    app_module, c = client
    r = post(c).get_json()
    assert r["passed"] is None and r["error"]
    assert app_module.store.answer_rows("answer")[0]["passed"] is None


def test_answer_validation(client):
    _, c = client
    assert post(c, ref="nope").status_code == 400
    assert post(c, listens="-1").status_code == 400
    assert post(c, kind="other").status_code == 400
