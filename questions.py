"""Level 4 questions (docs/UNITS.md, sections 18 and 30): one question answered in
one to two minutes, practised as a single-question loop.

Two sources, both re-read whenever they change:

    BEHAVIOURAL_FILE (builtin/behavioural.md, in the repository)
        - bq-01 Tell me about yourself.

    QUESTIONS_FILE (questions.md in the private content folder; optional)
        ## q-s3
        - 问题：How would you design the ranking stage of a video feed?
        - 要点：
          1. first key point
          2. second key point
          3. third key point

A system design question carries three key points, used to judge whether the
core of the question was answered and shown as the hint. A behavioural question
has none: the hint is the one-line structure. Records are kept by id.

Slide cards (cards.py) are a third kind (docs/UNITS.md, section 45): the slide is
shown, the spoken question is CARD_PROMPT, and the card's three points are the key
points. Their ids are "card-" plus the card's id.
"""

import re
from pathlib import Path

POINTS = 3
TOPICS = (
    "Behavioural",
    "Recommendation Systems",
    "ML System Design",
    "ML/AI Fundamentals",
    "Project Deep Dive",
)
PRACTICE_TYPES = ("Part 1 Quick Questions", "Part 2 Full Answer")


def _quick_topic(title):
    """Map legacy Part 1 group headings to the agreed five-topic taxonomy."""
    value = title.casefold()
    if any(x in value for x in ("recommend", "ranking", "serving")):
        return "Recommendation Systems"
    if any(x in value for x in ("evaluation", "training", "data", "machine learning")):
        return "ML/AI Fundamentals"
    if any(x in value for x in ("system design", "architecture")):
        return "ML System Design"
    if any(x in value for x in ("project", "deep dive")):
        return "Project Deep Dive"
    if any(x in value for x in ("behaviour", "behavior")):
        return "Behavioural"
    return "ML/AI Fundamentals"


BEHAVIOURAL_HINT = "Situation → what I did → result"
CARD_PROMPT = "Walk me through this part of your design."
CARD_PREFIX = "card-"


def card_question(card):
    """A slide card as a Part 2 question."""
    return {"id": CARD_PREFIX + card["id"], "kind": "card", "practice_type": PRACTICE_TYPES[1],
            "topic": "Recommendation Systems", "text": CARD_PROMPT, "points": list(card["points"]),
            "card": card["id"], "title": card["title"], "focus": card.get("focus", "")}

_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$")
_BQ_LINE = re.compile(r"^\s*[-*]\s+([A-Za-z]+-\d+)\s+(.+?)\s*$")   # "- bq-01 The question"
_HEADING = re.compile(r"^##\s+(\S+)\s*$")
_FIELD = re.compile(r"^\s*[-*]\s*(问题|要点|主题)\s*[:：]\s*(.*?)\s*$")
_POINT = re.compile(r"^\s*\d+[.)]\s+(.+?)\s*$")


def parse_behavioural(text):
    out, problems, seen = [], [], set()
    for line in text.splitlines():
        m = _BQ_LINE.match(line)
        if not m:
            continue
        qid, q = m.group(1), m.group(2)
        if qid in seen:
            problems.append(f"{qid}: 编号重复")
            continue
        seen.add(qid)
        out.append({"id": qid, "kind": "behavioural", "practice_type": PRACTICE_TYPES[1], "topic": "Behavioural", "text": q, "points": []})
    return out, problems


def parse_design(text):
    qs, problems, q, field = [], [], None, None
    for line in text.splitlines():
        m = _HEADING.match(line)
        if m:
            q = {"id": m.group(1), "kind": "design", "practice_type": PRACTICE_TYPES[1], "topic": "ML System Design", "text": "", "points": []}
            qs.append(q)
            field = None
            continue
        if q is None:
            continue
        f = _FIELD.match(line)
        if f:
            field = f.group(1)
            if field == "问题":
                q["text"] = f.group(2)
            elif field == "主题":
                if f.group(2) in TOPICS:
                    q["topic"] = f.group(2)
                else:
                    q["topic_error"] = True
                    problems.append(f"{q['id']}: 未知主题 {f.group(2)}")
            continue
        p = _POINT.match(line)
        if p and field == "要点":
            q["points"].append(p.group(1))
    good, seen = [], set()
    for q in qs:
        if not _ID.match(q["id"]) or q["id"] in seen:
            problems.append(f"{q['id']}: 编号不能用或者重复")
        elif q.get("topic_error"):
            continue
        elif not q["text"]:
            problems.append(f"{q['id']}: 没写问题")
        elif len(q["points"]) != POINTS:
            problems.append(f"{q['id']}: 要点应该是 {POINTS} 条，现在是 {len(q['points'])} 条")
        else:
            seen.add(q["id"])
            good.append(q)
    return good, problems


class _File:
    def __init__(self, path, parse):
        self.path, self.parse = Path(path), parse
        self.mtime, self.items, self.problems = None, [], []

    def read(self):
        if not self.path.is_file():
            self.mtime, self.items, self.problems = None, [], []
            return []
        mtime = self.path.stat().st_mtime
        if mtime != self.mtime:
            self.items, self.problems = self.parse(self.path.read_text(encoding="utf-8"))
            self.mtime = mtime
        return self.items


class Bank:
    """All Part 2 questions: behavioural first, then system design, then slide cards
    (when a deck is given). An id that appears twice keeps the first one."""

    def __init__(self, behavioural_file, questions_file, deck=None):
        self.files = [_File(behavioural_file, parse_behavioural), _File(questions_file, parse_design)]
        self.deck = deck

    def questions(self):
        out, seen = [], set()
        cards = [card_question(c) for c in self.deck.cards()] if self.deck is not None else []
        for q in [q for f in self.files for q in f.read()] + cards:
            if q["id"] not in seen:
                seen.add(q["id"])
                out.append(q)
        return out

    @property
    def problems(self):
        deck = self.deck.problems if self.deck is not None else []
        return [p for f in self.files for p in f.problems] + list(deck)

    def get(self, qid):
        return next((q for q in self.questions() if q["id"] == qid), None)

    def texts(self):
        return {q["text"] for q in self.questions()}


def hint(q):
    return q["points"] if q["points"] else [BEHAVIOURAL_HINT]


def parse_quick(text):
    """Read Part 1 questions, grouped by their level-two topic heading."""
    groups, current = [], None
    seen = set()
    for line in text.splitlines():
        heading = re.match(r"^##\s+(.+?)\s*$", line)
        if heading:
            current = {"id": heading.group(1), "title": heading.group(1), "topic": _quick_topic(heading.group(1)), "questions": []}
            groups.append(current)
            continue
        m = re.match(r"^\s*[-*]\s+(qq-\d+)\s+(.+?)\s*$", line)
        if m and current:
            qid, question = m.groups()
            if qid in seen:
                continue
            seen.add(qid)
            current["questions"].append({"id": qid, "kind": "quick", "practice_type": PRACTICE_TYPES[0],
                                         "topic": current["topic"], "text": question, "points": [],
                                         "group": current["id"], "group_title": current["title"]})
    return [g for g in groups if len(g["questions"]) == 4]


class QuickBank(_File):
    def __init__(self, path):
        super().__init__(path, lambda text: (parse_quick(text), []))

    def groups(self):
        return self.read()

    def questions(self):
        return [q for group in self.groups() for q in group["questions"]]

    def get(self, qid):
        return next((q for q in self.questions() if q["id"] == qid), None)

    def texts(self):
        return {q["text"] for q in self.questions()}
