"""Parse an expressions Markdown file into practice items.

The source file is a Markdown note with numbered sections ("## 1. ...")
holding tables whose columns are:

    表达 | 类别 | 发音/重音 | 中文释义 | 注意点 | 口语例句 | 优先级

and an optional "最值得优先掌握的 25 条" list of bold phrases.
Files exported through Google Drive may carry backslash escapes
(``\\#``, ``\\-``, ``\\*``), so those are removed before parsing.
"""

import hashlib
import re
from pathlib import Path

_ESCAPE = re.compile(r"\\([\\`*_{}\[\]()#+\-.!|>~])")
_SECTION = re.compile(r"^##\s+(\d+)\.\s+(.+?)\s*$")
_TOP_HEADING = re.compile(r"^##\s+.*25\s*条")
_TOP_ITEM = re.compile(r"^\d+\.\s+\*\*(.+?)\*\*")
_WORD = re.compile(r"[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*")

EMPTY = {"", "—", "-", "–"}

# what the "注意点" column can say besides tips: which turn of the dialogue the
# sentence is, the interviewer's line just before it, and (in the interaction
# expressions) the situation it is said in; parts are separated by "；"
_TURN = re.compile(r"(对话|独白|追问|回答)\s*(\d+(?:\.\d+)*)")
_INTERVIEWER = re.compile(r"面试官[:：]\s*([^；]+?)\s*(?:；|$)")
_CUE = re.compile(r"情境[:：]\s*([^；]+?)\s*(?:；|$)")


def unescape(text):
    return _ESCAPE.sub(r"\1", text)


def _cell(value):
    value = value.strip()
    return "" if value in EMPTY else value


def _item_id(example, seen):
    base = hashlib.sha1(example.strip().lower().encode("utf-8")).hexdigest()[:10]
    item_id, n = base, 2
    while item_id in seen:
        item_id, n = f"{base}-{n}", n + 1
    seen.add(item_id)
    return item_id


def tokens(text):
    return _WORD.findall(text)


def _stems(text):
    return {w.lower()[:5] for w in _WORD.findall(text) if len(w) > 2}


def parse_text(text):
    """Return (sections, items) parsed from the Markdown text."""
    sections, items, top_phrases = [], [], []
    seen_ids = set()
    current = None
    in_top = False

    for raw in text.splitlines():
        line = unescape(raw).rstrip()
        stripped = line.strip()

        m = _SECTION.match(stripped)
        if m:
            current = {"number": int(m.group(1)), "title": m.group(2)}
            sections.append(current)
            in_top = False
            continue
        if _TOP_HEADING.match(stripped):
            current, in_top = None, True
            continue
        if stripped.startswith("## "):
            current, in_top = None, False
            continue

        if in_top:
            t = _TOP_ITEM.match(stripped)
            if t:
                top_phrases.append(t.group(1).strip().rstrip("."))
            continue

        if current is None or not stripped.startswith("|"):
            continue
        cells = [c for c in stripped.strip("|").split("|")]
        if len(cells) < 7:
            continue
        if cells[0].strip() == "表达" or set(cells[0].strip()) <= {"-", ":"}:
            continue

        expression, category, stress, meaning, note, example, priority = (
            _cell(c) for c in cells[:7]
        )
        if not expression or not example:
            continue
        items.append({
            "id": _item_id(example, seen_ids),
            "section": current["number"],
            "section_title": current["title"],
            "expression": expression,
            "category": category,
            "stress": stress,
            "meaning": meaning,
            "note": note,
            "example": example,
            "priority": "high" if priority == "高" else "medium",
            "top25": False,
            **note_parts(note),
        })

    _mark_top(items, top_phrases)
    return sections, items


def note_parts(note):
    """The turn, interviewer line and situation held in a "注意点" cell."""
    turn = _TURN.search(note)
    interviewer = _INTERVIEWER.search(note)
    cue = _CUE.search(note)
    return {
        "turn": f"{turn.group(1)} {turn.group(2)}" if turn else "",
        "interviewer": interviewer.group(1).strip() if interviewer else "",
        "cue": cue.group(1).strip() if cue else "",
    }


def _mark_top(items, phrases):
    """Tag the item that best matches each top-25 phrase."""
    for phrase in phrases:
        target = _stems(phrase)
        if not target:
            continue
        best, best_score = None, 0.0
        for item in items:
            expr = _stems(item["expression"])
            both = expr | _stems(item["example"])
            score = len(target & expr) * 2 + len(target & both)
            score /= len(target) * 3
            if score > best_score:
                best, best_score = item, score
        if best is not None and best_score >= 0.5:
            best["top25"] = True


def parse_file(path):
    return parse_text(Path(path).read_text(encoding="utf-8"))
