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
