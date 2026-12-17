"""Exchange units and recall (docs/UNITS.md)."""
from datetime import date

from db import Recall, plan_next, recall_from_rows, recall_passed, stats_from_rows, unit_progress
from parser import note_parts, parse_file
from units import build_units, cards_of, clean_phrase, half_sentence, keywords, phrases_of, recall_view

D = date(2026, 12, 16)


def item(i, example, expression, category="重点", section=1):
    return {"id": i, "example": example, "expression": expression, "category": category, "section": section}


def test_note_parts():
    assert note_parts("面试官：Mainly long-term retention, but watch time matters too.；对话 1.3") == {
        "turn": "对话 1.3", "interviewer": "Mainly long-term retention, but watch time matters too.", "cue": ""}
    assert note_parts("独白 2.1")["turn"] == "独白 2.1"
    assert note_parts("情境：You need a moment to think.")["cue"] == "You need a moment to think."
    assert note_parts("用 **on** 表示就某事项达成一致。") == {"turn": "", "interviewer": "", "cue": ""}


def test_phrases_as_written_in_the_sentence():
    assert clean_phrase("The key advantage of this approach is...") == "The key advantage of this approach is"
    assert clean_phrase("Are we designing this from scratch?") == "Are we designing this from scratch"
    it = item("a", "The key advantage of this approach is that each task can weight the experts.",
              "The key advantage of this approach is...")
    assert phrases_of(it) == ["The key advantage of this approach is"]
    two = item("b", "Given these constraints, my recommendation would be to keep it simple.",
               "Given these constraints...; My recommendation would be...")
    assert phrases_of(two) == ["Given these constraints", "My recommendation would be"]
    # not found in the sentence, or a whole sentence: checked by its content words
    assert phrases_of(item("c", "We cache features.", "keep latency under control")) == []
    assert phrases_of(item("d", "Data drift means the input changes.", "Data drift means the input changes.", "句子")) == []
    assert recall_view(item("d", "Data drift means the input changes.", "x", "句子"))["mode"] == "sentence"


def test_hints():
    it = item("a", "Before jumping in, I'd like to clarify the requirements. Let me start with a few clarifying questions.",
              "clarify the requirements; Let me start with a few clarifying questions")
    assert keywords(it, phrases_of(it)) == ["clarify", "start"]
    one = item("b", "First, what are we optimizing for?", "What are we optimizing for")
    assert keywords(one, phrases_of(one)) == ["optimizing"]
    assert half_sentence("one two three four five") == "one two three …"
    assert half_sentence("one") == "one"


def test_pass_rule():
    assert recall_passed(2, 1, True)
    assert not recall_passed(3, 1, True)       # half the sentence was shown
    assert not recall_passed(1, 2, True)       # second try, after seeing the original
    assert not recall_passed(1, 1, False)


def rows(*attempts):
    return [{"item_id": i, "day": d, "created_at": d + "T10:00:00", "score": s} for i, d, s in attempts]


def recall_rows(*tries, ncards=None):
    """tries: (item_id, day, passed) for the whole sentence, or (item_id, day, passed, card)."""
    rows = [{"item_id": t[0], "day": t[1], "passed": t[2], "card": t[3] if len(t) > 3 else None} for t in tries]
    return Recall(recall_from_rows(rows), ncards or {})


UNITS = [
    {"id": "s1", "number": 1, "title": "One", "kind": "design", "items": ["a1", "a2", "a3"]},
    {"id": "s2", "number": 2, "title": "Two", "kind": "design", "items": ["b1", "b2"]},
    {"id": "interaction", "number": 0, "title": "I", "kind": "interaction", "items": ["x1", "x2", "x3", "x4", "x5"]},
]
# every design sentence read to the pass mark on earlier days; two interaction ones too
READ = stats_from_rows(rows(*[(i, "2026-12-10", 90) for i in ("a1", "a2", "a3", "b1", "b2", "x1", "x2")]), 80)


def test_unit_progress():
    rec = recall_rows(("a1", "2026-12-15", 1), ("a2", "2026-12-15", 0))
    p = unit_progress(UNITS[0], READ, rec)
    assert (p["level"], p["recalled"], p["total"]) == (2, 1, 3)
    assert unit_progress(UNITS[2], READ, rec)["level"] == 1       # some never read
    done = recall_rows(("b1", "2026-12-15", 1), ("b2", "2026-12-15", 1))
    assert unit_progress(UNITS[1], READ, done)["level"] == 3


def test_plan_order():
    rec = recall_rows(("a1", "2026-12-15", 1), ("a2", "2026-12-15", 0))
    plan = plan_next(UNITS, READ, rec, D, unit_n=8)
    q = [(x["id"], x["kind"], x["part"]) for x in plan["queue"]]
    assert q == [
        ("a2", "recall", "review"),                 # failed yesterday: first
        ("x1", "recall", "interaction"), ("x2", "recall", "interaction"),
        ("x3", "new", "interaction"),               # never read: read first
        ("a3", "recall", "unit"),                   # the current unit goes on where it stopped
    ]
    assert plan["unit"]["id"] == "s1"
    assert plan["counts"] == {"review": 1, "interaction": 3, "unit": 1}


def test_plan_moves_to_the_next_unit_and_skips_today():
    rec = recall_rows(("a1", "2026-12-16", 1), ("a2", "2026-12-16", 0), ("a3", "2026-12-16", 1))
    plan = plan_next(UNITS, READ, rec, D)
    assert [x["id"] for x in plan["queue"] if x["part"] == "unit"] == ["b1", "b2"]
    assert "a2" not in [x["id"] for x in plan["queue"]]       # failed today: back tomorrow, not now


def test_read_today_is_not_recalled_today():
    stats = stats_from_rows(rows(("a1", "2026-12-16", 90)), 80)
    plan = plan_next(UNITS[:1], stats, Recall({}, {}), D)
    # read to the pass mark today: recalling it straight away would prove nothing
    assert [x["id"] for x in plan["queue"]] == ["a2", "a3"]
    assert all(x["kind"] == "new" for x in plan["queue"])


def test_interaction_file_parses(tmp_path):
    from pathlib import Path
    _, items = parse_file(Path(__file__).parent.parent / "builtin" / "interaction.md")
    assert len(items) == 24
    assert all(i["cue"] for i in items)
    assert all(phrases_of(i) for i in items), [i["example"] for i in items if not phrases_of(i)]
    units = build_units([{"number": 1, "title": "x"}], items)
    assert len(units) == 1 and len(units[0]["items"]) == 24


def test_long_sentences_become_cards():
    it = item("a", "Before jumping into the architecture, I'd like to clarify the requirements and understand "
                   "the business context, so let me start with a few clarifying questions.",
              "clarify the requirements; Let me start with a few clarifying questions")
    assert [c["text"] for c in cards_of(it)] == [
        "I'd like to clarify the requirements and understand the business context.",
        "Let me start with a few clarifying questions.",
    ]
    q = item("b", "Are we designing this from scratch, or is there an existing model I can use to establish a baseline?",
             "Are we designing this from scratch?; establish a baseline")
    assert [c["text"] for c in cards_of(q)] == ["Are we designing this from scratch?",
                                                "Is there an existing model I can use to establish a baseline?"]
    # two phrases in one clause share a card; a short sentence stays whole
    same = item("c", "We run inference in batches on GPUs to improve throughput, which keeps the cost per request low.",
                "run inference in batches; throughput")
    assert cards_of(same) == [{"text": "We run inference in batches on GPUs to improve throughput.",
                               "phrases": ["run inference in batches", "throughput"]}]
    short = item("d", "Let me rephrase that more clearly.", "Let me rephrase that")
    assert cards_of(short) == [{"text": "Let me rephrase that more clearly.", "phrases": ["Let me rephrase that"]}]


def test_cards_are_planned_and_passed_one_by_one():
    rec = recall_rows(("a1", "2026-12-15", 1, 0), ("a1", "2026-12-15", 0, 1), ncards={"a1": 2})
    assert not rec.item_passed("a1")
    plan = plan_next(UNITS[:1], READ, rec, D)
    assert [(q["id"], q["card"], q["part"]) for q in plan["queue"]] == [
        ("a1", 1, "review"), ("a2", 0, "unit"), ("a3", 0, "unit")]
    # a pass saved before sentences were split stands for every card
    old = recall_rows(("a1", "2026-12-15", 1), ncards={"a1": 2})
    assert old.item_passed("a1")
