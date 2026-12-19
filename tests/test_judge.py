import pytest

from judge import Judge, JudgeError, parse_reply


def test_parse_reply():
    out = parse_reply('```json\n{"meaning": "95", "expression": 120, "corrected": " Are we building this from scratch? ",'
                      ' "tips": "加上 this", "phrase_note": ""}\n```')
    assert out == {"meaning": 95, "expression": 100, "corrected": "Are we building this from scratch?",
                   "tips": ["加上 this"], "phrase_note": ""}
    assert parse_reply('{"meaning": 10, "corrected": "x", "tips": ["a", "b", "c"]}')["tips"] == ["a", "b"]


@pytest.mark.parametrize("bad", ["no json here", '{"meaning": 50}', '{"corrected": "x"}', "{not json}"])
def test_parse_reply_refuses(bad):
    with pytest.raises(JudgeError):
        parse_reply(bad)


class Cfg:
    OPENAI_API_KEY = "k"
    OPENAI_TEXT_MODEL = "text-model"
    OPENAI_JUDGE_MODEL = "fast-model"
    OPENAI_JUDGE_TIER = "ultrafast"


REPLY = '{"meaning": 85, "expression": 90, "corrected": "Fine.", "tips": []}'


def test_fast_route_first_then_falls_back_and_remembers():
    calls = []
    def call(prompt, key, model, tier=None, **kw):
        calls.append((model, tier))
        if model == "fast-model":
            raise JudgeError("HTTP 404: model not found", status=404)
        return REPLY
    j = Judge(Cfg, call=call)
    out = j.judge("T", "中", [], "said")
    assert out["passed_meaning"] and out["model"] == "text-model"
    j.judge("T", "中", [], "said")
    assert calls == [("fast-model", "ultrafast"), ("text-model", None), ("text-model", None)]


def test_fast_route_used_when_it_works():
    j = Judge(Cfg, call=lambda prompt, key, model, tier=None, **kw: REPLY)
    assert j.judge("T", "中", [], "said")["model"] == "fast-model (ultrafast)"


def test_spoken_cue_is_english_and_names_one_priority():
    from judge import spoken_cue
    v = {"suggestions": [{"said": "x", "better": "First fix.", "why": "中文"}, {"said": "y", "better": "Second.", "why": ""}],
         "overall": "整体中文说明", "fixed": []}
    cue = spoken_cue(v, passed=False)
    assert cue.endswith("First fix.") and "Second." not in cue
    # no marks: never reads the Chinese overall note
    assert spoken_cue({"suggestions": [], "overall": "整体还行"}, passed=True) == "Good answer. Nothing important to change this time."
    assert "整体" not in spoken_cue({"suggestions": [], "overall": "整体还行"}, passed=False)
    assert spoken_cue(None) is None
    marks = [{"better": "a"}, {"better": "b"}]
    assert spoken_cue({"fixed": [1, 1]}, redo=True, marks=marks) == "You fixed both. Well done."
    assert spoken_cue({"fixed": [0, 0]}, redo=True, marks=marks).startswith("Not fixed yet")
    assert spoken_cue({"fixed": [1]}, redo=True, marks=marks[:1]) == "You fixed it. Well done."
    assert spoken_cue({"fixed": []}, redo=True, marks=[]) is None


def test_answer_prompt_carries_speech_measures_and_reply_carries_cefr():
    from judge import answer_prompt, parse_answer_reply
    p = answer_prompt({"kind": "behavioural", "text": "Tell me about yourself."}, [], "one two three four", {"speech_s": 2, "long_pauses": 1})
    assert "RATE: 120 words per minute" in p and "LONG_PAUSES: 1" in p
    assert "RATE" not in answer_prompt({"kind": "behavioural", "text": "Q"}, [], "x")
    out = parse_answer_reply('{"content_ok": true, "suggestions": [], "cefr": {"fluency": 70, "coherence": 66, "vocabulary": 72, "grammar": 61}}', 0, 0)
    assert out["cefr"]["grammar"] == 61
    assert parse_answer_reply('{"content_ok": true, "suggestions": []}', 0, 0)["cefr"] is None   # missing is not a failure
