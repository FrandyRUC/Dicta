"""Exchange units (see docs/UNITS.md).

A unit is one section of the content: its sentences in order, as they are said
in the interview. The interaction expressions are a unit of their own.
Nothing here is stored; units are worked out from the content each time.

For recall (level 2) every sentence gets what is checked and what is hinted:

- phrases: the parts to learn ("表达" split on ";"), as they appear in the
  sentence. A sentence whose phrases cannot be found in it, or of category
  "句子", is checked by its content words instead (mode "sentence").
- keywords: one content word from each phrase (2 to 3 in all), the second
  rung of the hint ladder.
- half: the first half of the sentence, the third rung.
"""

import re

from parser import tokens

INTERACTION_SECTION = 0
INTERACTION_TITLE = "互动表达 — Interaction"

# words that carry no content: never a keyword, not counted in sentence mode
STOP = {
    "a", "an", "the", "and", "or", "but", "so", "if", "as", "at", "by", "for", "from", "in",
    "into", "of", "on", "to", "with", "is", "are", "was", "were", "be", "been", "am", "do",
    "does", "did", "not", "will", "would", "can", "could", "should", "have", "has", "had",
    "i", "we", "you", "they", "he", "she", "it", "its", "us", "me", "my", "our", "your",
    "their", "this", "that", "these", "those", "there", "then", "than", "what", "which",
    "i'd", "i'm", "i've", "i'll", "we're", "we've", "we'd", "we'll", "it's", "that's",
    "there's", "let's", "let", "don't", "doesn't", "didn't", "isn't", "aren't", "can't", "won't",
    "here's", "haven't", "just", "some", "about", "like", "also", "very", "really",
}

_TRAIL = re.compile(r"[\s.?!…,;:]+$")


def clean_phrase(phrase):
    """'The key advantage of this approach is...' → 'The key advantage of this approach is'."""
    return _TRAIL.sub("", phrase.replace("...", "").replace("…", "")).strip()


def phrases_of(item):
    """The parts to learn, as written in the sentence; [] when the sentence as a whole is checked."""
    if item.get("category") == "句子":
        return []
    example = item["example"].lower()
    parts = [clean_phrase(p) for p in re.split(r"[;；]", item["expression"])]
    parts = [p for p in parts if p]
    if not parts or any(p.lower() not in example for p in parts):
        return []
    return parts


def content_words(text):
    return [t for t in tokens(text) if t.lower() not in STOP]


def keywords(item, phrases):
    """2 to 3 words to jog the memory: one from each phrase first."""
    pools = [content_words(p) for p in phrases] if phrases else []
    if not pools:
        words = content_words(item["example"])
        if not words:
            return []
        # spread over the sentence: first, middle, last
        picks = [words[0], words[len(words) // 2], words[-1]]
        return list(dict.fromkeys(picks))
    out = []
    for pool in pools:
        if pool and pool[0] not in out:
            out.append(pool[0])
    # one phrase only: a second word from it, if it has one
    for pool in pools:
        for w in pool[1:]:
            if len(out) >= 2:
                break
            if w not in out:
                out.append(w)
    return out[:3]


def half_sentence(example):
    words = example.split()
    n = max(1, (len(words) + 1) // 2)
    return " ".join(words[:n]) + (" …" if n < len(words) else "")


def recall_view(item):
    phrases = phrases_of(item)
    return {
        "phrases": phrases,
        "mode": "phrases" if phrases else "sentence",
        "keywords": keywords(item, phrases),
        "half": half_sentence(item["example"]),
    }


def build_units(sections, items):
    """Units in practice order: the interaction expressions last among equals,
    but they are mixed into each round anyway (see db.plan_next)."""
    titles = {s["number"]: s["title"] for s in sections}
    order, members = [], {}
    for item in items:
        n = item["section"]
        if n not in members:
            order.append(n)
            members[n] = []
        members[n].append(item["id"])
    units = []
    for n in order:
        units.append({
            "id": "interaction" if n == INTERACTION_SECTION else f"s{n}",
            "number": n,
            "title": titles.get(n, str(n)),
            "kind": "interaction" if n == INTERACTION_SECTION else "design",
            "items": members[n],
        })
    return units
