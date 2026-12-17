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


def openai_judge(prompt, key, model, timeout=20, tier=None):
    payload = {"model": model, "instructions": INSTRUCTIONS, "input": prompt}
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
