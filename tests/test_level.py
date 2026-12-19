import json

from level import band, estimate, parse_cefr, TARGET_SCORE


def row(scores, try_no=1, hint=0, day="2026-12-18", ref="bq-01"):
    v = {"content_ok": True, "suggestions": []}
    if scores is not None:
        v["cefr"] = dict(zip(("fluency", "coherence", "vocabulary", "grammar"), scores))
    return {"try_no": try_no, "hint": hint, "day": day, "ref": ref, "verdict": json.dumps(v)}


def test_bands_follow_cefr_cut_points():
    assert [band(s) for s in (10, 40, 59, 60, 74, 75, 89, 90, 100)] == ["A2", "B1", "B1", "B2", "B2", "C1", "C1", "C2", "C2"]
    assert TARGET_SCORE == 75


def test_parse_cefr_clips_and_rejects_partial():
    assert parse_cefr({"fluency": 120, "coherence": "70", "vocabulary": 65.6, "grammar": -3}) == \
        {"fluency": 100, "coherence": 70, "vocabulary": 66, "grammar": 0}
    assert parse_cefr({"fluency": 70}) is None and parse_cefr("B2") is None and parse_cefr(None) is None


def test_no_estimate_until_three_scored_first_answers():
    rows = [row([70, 70, 70, 70]), row([70, 70, 70, 70], try_no=2), row([70, 70, 70, 70], hint=1), row(None)]
    e = estimate(rows)
    assert e["ready"] is False and e["answers"] == 1 and e["needed"] == 3


def test_estimate_is_the_mean_of_the_last_five():
    rows = [row([40, 40, 40, 40])] + [row([70, 64, 72, 66]) for _ in range(5)]
    e = estimate(rows)
    assert e["ready"] and e["based_on"] == 5 and e["answers"] == 6
    assert e["dimensions"] == {"fluency": 70, "coherence": 64, "vocabulary": 72, "grammar": 66}
    assert e["score"] == 68 and e["level"] == "B2" and e["to_target"] == 7
    assert e["pronunciation_included"] is False


def qrow(scores, ref, day="2026-12-18", at="2026-12-18T10:00", try_no=1):
    r = row(scores, try_no=try_no, day=day, ref=ref)
    r["created_at"] = at
    return r


def test_a_quick_group_is_one_result_averaged_over_its_answers():
    from level import results
    group = {"q1": "eval", "q2": "eval", "q3": "eval", "q9": "ranking"}.get
    quick = [qrow([60, 60, 60, 60], "q1", at="T1"), qrow([80, 80, 80, 80], "q2", at="T2"),
             qrow([99, 99, 99, 99], "q3", at="T3", try_no=2),          # a redo does not count
             qrow([70, 70, 70, 70], "q9", day="2026-12-19", at="T5")]
    full = [dict(row([50, 50, 50, 50]), created_at="T4")]
    out = results(full, quick, group)
    assert [(r["kind"], r["score"], r["answers"]) for r in out] == [("quick", 70, 2), ("full", 50, 1), ("quick", 70, 1)]


def test_estimate_mixes_both_and_reports_each_part_and_the_start():
    from level import estimate
    quick = [qrow([50 + i, 50 + i, 50 + i, 50 + i], f"q{i}", day=f"2026-12-{10 + i}", at=f"2026-12-{10 + i}") for i in range(6)]
    full = [dict(row([80, 80, 80, 80]), created_at="2026-12-30")]
    e = estimate(full, quick, lambda ref: ref)
    assert e["ready"] and e["answers"] == 7
    assert e["parts"]["full"] == {"score": 80, "level": "C1", "results": 1}
    assert e["parts"]["quick"]["results"] == 5
    assert e["score"] == round((52 + 53 + 54 + 55 + 80) / 5)   # last five results
    assert e["start_score"] == 52                                # first five, for "since you started"
    assert [h["kind"] for h in e["history"]][-1] == "full"


def test_scores_given_afterwards_and_baseline_answers_count():
    from level import estimate, unscored
    full = [{"id": 1, "kind": "answer", "try_no": 1, "hint": 0, "transcript": "x", "verdict": json.dumps({"content_ok": True}),
             "cefr": json.dumps({"fluency": 70, "coherence": 70, "vocabulary": 70, "grammar": 70}), "created_at": "T1"},
            {"id": 2, "kind": "answer", "try_no": 2, "hint": 0, "transcript": "redo", "verdict": None, "created_at": "T2"},
            {"id": 3, "kind": "quick", "try_no": 1, "hint": 0, "transcript": "y", "verdict": None, "created_at": "T3"},
            {"id": 4, "kind": "answer", "try_no": 1, "hint": 1, "transcript": "with hint", "verdict": None, "created_at": "T4"}]
    tests = [{"id": 9, "question": "a1", "transcript": "t", "cefr": json.dumps({"fluency": 80, "coherence": 80, "vocabulary": 80, "grammar": 80}),
              "created_at": "T5"},
             {"id": 10, "question": "a2", "transcript": "t", "cefr": None, "created_at": "T6"}]
    assert unscored(full, tests) == [("answer", 3), ("assessment", 10)]    # never a redo or a hinted answer
    e = estimate(full, [], None, tests)
    assert e["answers"] == 2 and [h["kind"] for h in e["history"]] == ["full", "test"]
    assert e["parts"]["test"]["score"] == 80


def test_pronunciation_summary_stays_apart():
    from level import pronunciation
    assert pronunciation([]) is None
    p = pronunciation([{"score": 80, "accuracy": 90, "fluency": 85, "prosody": 70}, {"score": 70, "accuracy": 80, "fluency": None, "prosody": 60}])
    assert p == {"readings": 2, "accuracy": 85, "fluency": 85, "prosody": 65, "score": 75}
