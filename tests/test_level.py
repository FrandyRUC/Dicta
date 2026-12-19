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
