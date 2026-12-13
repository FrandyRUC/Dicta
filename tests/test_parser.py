from pathlib import Path

from parser import parse_file, parse_text

SAMPLE = Path(__file__).parent.parent / "content" / "sample.md"

ESCAPED = r"""\---
title: "x"
\---

\#\# 5. 模型选型与训练 — Model Selection and Training

| 表达 | 类别 | 发音/重音 | 中文释义 | 注意点 | 口语例句 | 优先级 |
|---|---|---|---|---|---|---|
| optimize for user retention | 搭配 | — | 以用户留存为优化目标 | 易错：\*\*optimize for\*\* 表示方向。 | We optimize for long-term retention rather than clicks alone. | 高 |
| gating network | 术语 | GAT-ing NET-work | 门控网络 | — | Each task has its own gating network to combine expert outputs. | 中 |

\#\# 最值得优先掌握的 25 条

1\. \*\*optimize for long-term retention\*\* — 体现业务目标。
"""


def test_sample_parses():
    sections, items = parse_file(SAMPLE)
    assert [s["number"] for s in sections] == [1, 2]
    assert len(items) == 8
    assert all(i["example"] and i["expression"] for i in items)
    assert len({i["id"] for i in items}) == len(items)


def test_top25_marked():
    _, items = parse_file(SAMPLE)
    top = {i["expression"] for i in items if i["top25"]}
    assert top == {
        "clarify the requirements",
        "start with a simple baseline",
        "The main trade-off is...",
    }


def test_escaped_markdown():
    sections, items = parse_text(ESCAPED)
    assert sections[0]["number"] == 5
    first, second = items
    assert first["note"] == "易错：**optimize for** 表示方向。"
    assert first["priority"] == "high" and first["top25"]
    assert second["stress"] == "GAT-ing NET-work"
    assert second["priority"] == "medium"
    assert first["stress"] == ""


def test_ids_stable_across_inserts():
    _, before = parse_text(ESCAPED)
    extra = ESCAPED.replace(
        "| gating network",
        "| new row | 搭配 | — | 新 | — | A brand new example sentence. | 高 |\n| gating network",
    )
    _, after = parse_text(extra)
    ids_before = {i["example"]: i["id"] for i in before}
    for item in after:
        if item["example"] in ids_before:
            assert item["id"] == ids_before[item["example"]]
