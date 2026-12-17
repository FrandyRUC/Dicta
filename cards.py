"""Level 3 cards (docs/UNITS.md, sections 3a and 17): talk about a slide for about 30 seconds.

The cards live in the private content folder, not in this repository:

    CARDS_DIR/cards.md          one card per "## <id> <title>" heading
    CARDS_DIR/slides/NN.png     one image per slide

Under each heading:

    - 幻灯片：07
    - 讲哪部分：Three-tower（中栏）
    - 要点：
      1. first key point
      2. second key point
      3. third key point

The id is the first word of the heading (e.g. "07b"); practice records are kept
by it, so editing the points keeps the record and renaming the id starts afresh.
A card with a missing slide image, or without exactly three points, is skipped
(and reported in `problems`), so one bad card never hides the rest.
"""

import re
from pathlib import Path

POINTS = 3

_HEADING = re.compile(r"^##\s+(\S+)\s+(.+?)\s*$")
_FIELD = re.compile(r"^\s*[-*]\s*(幻灯片|讲哪部分|要点)\s*[:：]\s*(.*?)\s*$")
_POINT = re.compile(r"^\s*\d+[.)]\s+(.+?)\s*$")
_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$")
_IMAGE_TYPES = (".png", ".jpg", ".jpeg", ".webp")


def parse_cards(text):
    """[{id, title, slide, focus, points}] in file order, and a list of problems found."""
    cards, problems, card, field = [], [], None, None
    for line in text.splitlines():
        m = _HEADING.match(line)
        if m:
            card = {"id": m.group(1), "title": m.group(2), "slide": "", "focus": "", "points": []}
            cards.append(card)
            field = None
            continue
        if card is None:
            continue
        f = _FIELD.match(line)
        if f:
            field = f.group(1)
            if field == "幻灯片":
                card["slide"] = f.group(2)
            elif field == "讲哪部分":
                card["focus"] = "" if f.group(2) in ("整页", "") else f.group(2)
            continue
        p = _POINT.match(line)
        if p and field == "要点":
            card["points"].append(p.group(1))
    good, seen = [], set()
    for c in cards:
        if not _ID.match(c["id"]) or c["id"] in seen:
            problems.append(f"{c['id']}: 编号不能用或者重复")
        elif len(c["points"]) != POINTS:
            problems.append(f"{c['id']}: 要点应该是 {POINTS} 条，现在是 {len(c['points'])} 条")
        elif not c["slide"]:
            problems.append(f"{c['id']}: 没写是哪一页幻灯片")
        else:
            seen.add(c["id"])
            good.append(c)
    return good, problems


def slide_file(folder, slide):
    """The image of a slide ("07" → slides/07.png), or None."""
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,32}", slide or ""):
        return None
    for ext in _IMAGE_TYPES:
        p = Path(folder) / "slides" / f"{slide}{ext}"
        if p.is_file():
            return p
    return None


class Deck:
    """The cards of CARDS_DIR, re-read whenever cards.md changes."""

    def __init__(self, folder):
        self.folder = Path(folder)
        self._mtime = None
        self._cards = []
        self.problems = []

    @property
    def path(self):
        return self.folder / "cards.md"

    def cards(self):
        if not self.path.is_file():
            self._mtime, self._cards, self.problems = None, [], []
            return []
        mtime = self.path.stat().st_mtime
        if mtime != self._mtime:
            cards, problems = parse_cards(self.path.read_text(encoding="utf-8"))
            ok = []
            for c in cards:
                image = slide_file(self.folder, c["slide"])
                if image is None:
                    problems.append(f"{c['id']}: 找不到幻灯片图片 slides/{c['slide']}.png")
                    continue
                ok.append({**c, "image": image})
            self._mtime, self._cards, self.problems = mtime, ok, problems
        return self._cards

    def get(self, card_id):
        return next((c for c in self.cards() if c["id"] == card_id), None)


def public(card):
    """What the page gets: everything but the image's path on disk."""
    return {k: v for k, v in card.items() if k != "image"}
