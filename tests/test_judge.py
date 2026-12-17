import pytest

from judge import JudgeError, parse_reply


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
