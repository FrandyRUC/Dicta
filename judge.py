"""The AI judge for recall (docs/UNITS.md): did what was said get the meaning
across, and how would it be said correctly? One call to the OpenAI Responses API.

Meaning decides the pass, not the wording: a different way of saying the same
thing is fine. The reply also carries the fewest changes that make what was said
correct and natural, which the page shows marked on the user's own words.
"""

import json
import re

from tts import TTSError, _post
from translate import _output_text

PASS_MEANING = 80

INSTRUCTIONS = """You help a Chinese machine learning engineer practise spoken English for technical job interviews.
He was shown the Chinese meaning of one English sentence and said it in English from memory.

You get:
TARGET: the English sentence he is practising
CHINESE: the meaning he was shown
PHRASES: expressions he is learning (may be empty)
SAID: a speech-to-text transcript of what he said

Reply with one JSON object only, no code fences:
{"meaning": integer 0-100, how much of the meaning of CHINESE and TARGET his answer gets across. Saying the same thing in other words scores high. Missing or wrong content scores low.
 "expression": integer 0-100, how correct and natural his English is, spoken in an interview.
 "corrected": his sentence with the fewest changes that make it correct, natural English that says what CHINESE says. Keep his words and structure wherever they are fine. If it is already fine, repeat it unchanged. If he said almost nothing, give TARGET.
 "tips": at most 2 short notes in Simplified Chinese on the most useful changes and why, or [] when nothing needs changing. Any English you write in a note must be correct English.
 "phrase_note": if he did not use a PHRASE, one short note in Simplified Chinese showing how it fits his sentence (quote the correct English); otherwise ""}

A transcript cannot show punctuation, capital letters or hesitation: never judge those, and ignore filler words like um.
Do not mark down spelling variants of technical terms or numbers written as digits."""


class JudgeError(Exception):
    def __init__(self, message, status=None):
        super().__init__(message)
        self.status = status


def _prompt(target, chinese, phrases, said):
    return (f"TARGET: {target}\nCHINESE: {chinese or '(not available)'}\n"
            f"PHRASES: {'; '.join(phrases) if phrases else '(none)'}\nSAID: {said}")


def _int(value):
    try:
        return max(0, min(100, int(round(float(value)))))
    except (TypeError, ValueError):
        return None


def parse_reply(text):
    """The judge's JSON, checked and clipped; raises JudgeError when unusable."""
    t = text.strip()
    t = re.sub(r"^```(?:json)?\s*|\s*```$", "", t)
    m = re.search(r"\{.*\}", t, re.S)
    if not m:
        raise JudgeError("no JSON in the reply")
    try:
        data = json.loads(m.group(0))
    except json.JSONDecodeError as exc:
        raise JudgeError(f"bad JSON: {exc}") from exc
    meaning, expression = _int(data.get("meaning")), _int(data.get("expression"))
    corrected = str(data.get("corrected") or "").strip()
    if meaning is None or not corrected:
        raise JudgeError("meaning or corrected missing")
    tips = data.get("tips") or []
    if isinstance(tips, str):
        tips = [tips]
    return {
        "meaning": meaning,
        "expression": expression,
        "corrected": corrected[:400],
        "tips": [str(x).strip()[:200] for x in tips if str(x).strip()][:2],
        "phrase_note": str(data.get("phrase_note") or "").strip()[:200],
    }


def openai_judge(prompt, key, model, timeout=20, tier=None, instructions=INSTRUCTIONS):
    payload = {"model": model, "instructions": instructions, "input": prompt}
    if tier:
        payload["service_tier"] = tier
    try:
        raw = _post("https://api.openai.com/v1/responses", json.dumps(payload).encode("utf-8"),
                    {"Authorization": f"Bearer {key}", "Content-Type": "application/json"}, timeout=timeout)
    except TTSError as exc:
        raise JudgeError(str(exc), status=exc.status) from exc
    out = _output_text(json.loads(raw))
    if not out:
        raise JudgeError("empty reply")
    return out


class Judge:
    """The fast route first (a small model on the fastest service tier); when that
    is refused (no access, tier not offered), the text model on the standard tier,
    and the fast route is not tried again until the app restarts."""

    def __init__(self, config, call=openai_judge):
        self.config = config
        self.call = call
        self.fast_ok = True

    @property
    def enabled(self):
        return bool(self.config.OPENAI_API_KEY)

    def _routes(self):
        c = self.config
        fast = (c.OPENAI_JUDGE_MODEL, c.OPENAI_JUDGE_TIER or None)
        slow = (c.OPENAI_TEXT_MODEL, None)
        return [fast, slow] if self.fast_ok and fast != slow else [slow]

    def judge(self, target, chinese, phrases, said):
        if not self.enabled:
            raise JudgeError("OPENAI_API_KEY is not set")
        prompt = _prompt(target, chinese, phrases, said)
        routes = self._routes()
        for n, (model, tier) in enumerate(routes):
            try:
                # the fast route must be fast: if it hangs, the standard one still has time
                reply = self.call(prompt, self.config.OPENAI_API_KEY, model, tier=tier, timeout=8 if tier else 20)
            except JudgeError as exc:
                if n == len(routes) - 1:
                    raise
                if exc.status in (400, 403, 404):       # not available to this key: stop trying it
                    self.fast_ok = False
                continue
            out = parse_reply(reply)
            out["passed_meaning"] = out["meaning"] >= PASS_MEANING
            out["model"] = model + (f" ({tier})" if tier else "")
            return out
        raise JudgeError("no route")

    def judge_talk(self, card, said):
        """Level 3: which of the card's key points came across, and at most two
        suggestions. A long answer: accuracy matters more than speed, so the text
        model on the standard tier."""
        if not self.enabled:
            raise JudgeError("OPENAI_API_KEY is not set")
        model = self.config.OPENAI_TEXT_MODEL
        reply = self.call(talk_prompt(card, said), self.config.OPENAI_API_KEY, model, tier=None,
                          timeout=30, instructions=TALK_INSTRUCTIONS)
        out = parse_talk_reply(reply, len(card["points"]))
        out["model"] = model
        return out


# ---------- level 3: talking about a slide (docs/UNITS.md, sections 20 and 22) ----------

TALK_INSTRUCTIONS = """You help a Chinese machine learning engineer practise spoken English for technical job interviews.
He looked at one slide of his own system design deck and talked about one part of it in English for about 30 seconds.

You get:
SLIDE: the card's title
PART: which part of the slide he was asked to talk about
POINTS: the numbered key points the talk should cover
SAID: a speech-to-text transcript of what he said

Reply with one JSON object only, no code fences:
{"points": one true/false per POINT, in order. True when the idea of that point came across, in any words. Only naming a thing without saying what it does or why does not count.
 "content_note": one short sentence in Simplified Chinese on what he covered and what was missing,
 "suggestions": at most 2 items, the changes that would help most in an interview, most important first. Each item is
   {"column": "content" or "language",
    "said": for "language", the exact words from SAID the change is about (a short stretch copied from SAID, not the whole answer); for "content", "",
    "better": correct, natural spoken English: for "language", the same stretch with the fewest changes; for "content", one sentence that covers what was missing or wrong,
    "why": a short note in Simplified Chinese}
   Use "content" for a key point that was missed or an obvious technical mistake; do not pick at fine technical detail.
   Use "language" for grammar, word choice or unclear wording that would bother an interviewer.
   [] when nothing is worth changing.}

A transcript cannot show punctuation, capital letters or hesitation: never judge those, and ignore filler words like um.
Do not mark down spelling variants of technical terms or numbers written as digits.
Any English you write must be correct English. Never write an incorrect English sentence as an example."""


def talk_prompt(card, said):
    points = "\n".join(f"{n}. {p}" for n, p in enumerate(card["points"], 1))
    return (f"SLIDE: {card['title']}\nPART: {card.get('focus') or 'the whole slide'}\n"
            f"POINTS:\n{points}\nSAID: {said}")


def _json_object(text):
    t = re.sub(r"^```(?:json)?\s*|\s*```$", "", text.strip())
    m = re.search(r"\{.*\}", t, re.S)
    if not m:
        raise JudgeError("no JSON in the reply")
    try:
        return json.loads(m.group(0))
    except json.JSONDecodeError as exc:
        raise JudgeError(f"bad JSON: {exc}") from exc


def parse_talk_reply(text, n_points):
    """The level 3 judge's JSON, checked and clipped; raises JudgeError when unusable."""
    data = _json_object(text)
    points = data.get("points")
    if not isinstance(points, list) or len(points) != n_points:
        raise JudgeError("points missing or of the wrong length")
    points = [1 if p is True or str(p).strip().lower() in ("true", "1", "yes") else 0 for p in points]
    out = []
    for s in data.get("suggestions") or []:
        if not isinstance(s, dict):
            continue
        column = "language" if s.get("column") == "language" else "content"
        better = str(s.get("better") or "").strip()[:300]
        if not better:
            continue
        out.append({"column": column, "said": str(s.get("said") or "").strip()[:300] if column == "language" else "",
                    "better": better, "why": str(s.get("why") or "").strip()[:200]})
    return {"points": points, "content_note": str(data.get("content_note") or "").strip()[:200],
            "suggestions": out[:2]}
