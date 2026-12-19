"""The AI judge for recall (docs/UNITS.md): did what was said get the meaning
across, and how would it be said correctly? One call to the judging model: OpenAI or Claude,
as JUDGE_PROVIDER says (llm.py).

Meaning decides the pass, not the wording: a different way of saying the same
thing is fine. The reply also carries the fewest changes that make what was said
correct and natural, which the page shows marked on the user's own words.
"""

import json
import re

from tts import TTSError, _post
from translate import _output_text
from level import parse_cefr
import llm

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


def anthropic_judge(prompt, key, model, timeout=20, tier=None, instructions=INSTRUCTIONS):
    """The same call on Claude; `tier` has no meaning there and is ignored."""
    try:
        return llm.anthropic_text(prompt, key, model, instructions, timeout=timeout)
    except TTSError as exc:
        raise JudgeError(str(exc), status=exc.status) from exc


class Judge:
    """The fast route first (a small model; on OpenAI, on the fastest service tier); when
    that is refused (no access, tier not offered), the text model on the standard tier,
    and the fast route is not tried again until the app restarts.

    `call` is used whatever the provider when given (tests); otherwise the provider's own."""

    def __init__(self, config, call=None):
        self.config = config
        self._call = call
        self.fast_ok = True

    @property
    def provider(self):
        return llm.provider(self.config)

    @property
    def call(self):
        if self._call:
            return self._call
        return anthropic_judge if self.provider == "anthropic" else openai_judge

    @call.setter
    def call(self, fn):
        self._call = fn

    @property
    def key(self):
        return llm.key(self.config)

    @property
    def text_model(self):
        c = self.config
        return c.ANTHROPIC_TEXT_MODEL if self.provider == "anthropic" else c.OPENAI_TEXT_MODEL

    @property
    def enabled(self):
        return bool(self.key)

    def _missing(self):
        return JudgeError(("ANTHROPIC_API_KEY" if self.provider == "anthropic" else "OPENAI_API_KEY") + " is not set")

    def _routes(self):
        c = self.config
        if self.provider == "anthropic":
            fast, slow = (c.ANTHROPIC_FAST_MODEL, None), (c.ANTHROPIC_TEXT_MODEL, None)
        else:
            fast = (c.OPENAI_JUDGE_MODEL, c.OPENAI_JUDGE_TIER or None)
            slow = (c.OPENAI_TEXT_MODEL, None)
        return [fast, slow] if self.fast_ok and fast != slow else [slow]

    def judge(self, target, chinese, phrases, said):
        if not self.enabled:
            raise self._missing()
        prompt = _prompt(target, chinese, phrases, said)
        routes = self._routes()
        for n, (model, tier) in enumerate(routes):
            try:
                # the fast route must be fast: if it hangs, the standard one still has time
                reply = self.call(prompt, self.key, model, tier=tier, timeout=8 if tier else 20)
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
            raise self._missing()
        model = self.text_model
        reply = self.call(talk_prompt(card, said), self.key, model, tier=None,
                          timeout=30, instructions=TALK_INSTRUCTIONS)
        out = parse_talk_reply(reply, len(card["points"]))
        out["model"] = model
        return out

    def judge_answer(self, question, said, marks=(), metrics=None):
        """Level 4, first answer (a retest too, when there are marks from before): the
        content in one sentence, at most two changes to the English, and whether the
        earlier marks are now right. A long answer: the text model, standard tier."""
        if not self.enabled:
            raise self._missing()
        marks = list(marks)
        model = self.text_model
        reply = self.call(answer_prompt(question, marks, said, metrics), self.key, model, tier=None,
                          timeout=30, instructions=ANSWER_INSTRUCTIONS)
        out = parse_answer_reply(reply, len(question.get("points") or []) if question["kind"] in ("design", "card") else 0, len(marks))
        out["model"] = model
        return out

    def judge_quick(self, question, said, marks=(), metrics=None):
        if not self.enabled:
            raise self._missing()
        model = self.text_model
        prompt = ("QUESTION: " + question["text"] + "\nMARKS:\n" + _marks_text(marks) + "\n"
                  + _speech_lines(said, metrics) + "SAID: " + said)
        reply = self.call(prompt, self.key, model, tier=None, timeout=30,
                          instructions=QUICK_INSTRUCTIONS)
        out = parse_answer_reply(reply, 0, len(marks))
        out["model"] = model
        return out

    def judge_cefr(self, question_text, said, metrics=None):
        """Only the four CEFR scores, for an answer saved before scoring existed or a baseline-test
        answer. The same rubric and model as the answer judge, so the scores are comparable."""
        if not self.enabled:
            raise self._missing()
        model = self.text_model
        prompt = f"QUESTION: {question_text}\n{_speech_lines(said, metrics)}SAID: {said}"
        reply = self.call(prompt, self.key, model, tier=None, timeout=30, instructions=CEFR_ONLY_INSTRUCTIONS)
        cefr = parse_cefr(_json_object(reply).get("cefr"))
        if not cefr:
            raise JudgeError("no CEFR scores in the reply")
        return cefr

    def judge_redo(self, question, said, marks):
        """Level 4, the second answer right after the feedback: only whether the marks were fixed."""
        if not self.enabled:
            raise self._missing()
        model = self.text_model
        reply = self.call(redo_prompt(question, marks, said), self.key, model, tier=None,
                          timeout=30, instructions=REDO_INSTRUCTIONS)
        out = parse_redo_reply(reply, len(marks))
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


# ---------- level 4: one full answer, as a single-question loop (docs/UNITS.md, sections 21, 30, 31) ----------

CEFR_SPEC = """his spoken English in this answer rated on the CEFR (Common European Framework of Reference) spoken-production descriptors, four integers from 0 to 100:
   {"fluency": how smoothly he keeps going: few false starts, restarts and word searches (use RATE, LONG_PAUSES and REACTION when given),
    "coherence": whether the answer is organised and the ideas are linked so a listener can follow it,
    "vocabulary": range and precision of words and collocations for technical interview talk,
    "grammar": grammatical control: errors, and whether they get in the way of meaning}
   Scale: 0–39 A2 or below, 40–59 B1, 60–74 B2, 75–89 C1, 90–100 C2. Rate what this answer shows, not what he might do elsewhere. Be calibrated, not generous: C1 means a listener at a technology company would find it fluent and precise with only occasional slips."""

ANSWER_INSTRUCTIONS = """You help a Chinese machine learning engineer practise spoken English for technical job interviews.
He heard one interview question and answered it out loud in English, for one to two minutes.
English is what he is practising; his technical knowledge is not being tested.

You get:
KIND: "design" (a system design question) or "behavioural"
QUESTION: the question
POINTS: for a design question, the numbered key points a good answer covers (may be empty)
MARKS: changes suggested to him earlier on this question (may be empty), each a numbered pair: SAID was how he put it then, BETTER the better way
SAID: a speech-to-text transcript of his answer now

Reply with one JSON object only, no code fences:
{"content_ok": true or false.
   design: true when he answered the core of the question and said nothing obviously technically wrong.
   behavioural: true when he answered what was asked and made the situation, what he himself did, and the result clear.
 "points": design with POINTS: one true/false per POINT, in order (true when the idea came across, in any words); otherwise [],
 "content_note": ONE short sentence in Simplified Chinese on the content: what was missing or unclear, or that it was fine. Do not pick at fine technical detail.
 "overall": one or two short sentences in Simplified Chinese on the English of the answer as a whole: what most needs to change overall (for example structure, linking the steps, tense, too much filler), or that it was fine.
 "corrected": the whole of SAID with the fewest changes that make it clear, correct, natural spoken English. Fix every real error, not only the ones in "suggestions", but keep his words, his order and his structure wherever they are fine; do not polish what is already fine. Never add facts, numbers or experience he did not say. Keep filler words out.
 "suggestions": at most 2 changes to his English, the ones that would help most in an interview. Pick them in this order:
   1. what stops him being understood: the meaning is unclear, or the answer loses its structure so a listener cannot follow which step he is on;
   2. what an interviewer would notice: a missing trade-off or result, a sentence that goes round in circles, a lot of filler;
   3. wording that is understandable but not what a fluent speaker would say.
   Leave grammar slips that do not affect the meaning alone, unless the same slip comes up again and again.
   Mention pronunciation only when a word in SAID looks misrecognised in a way that changes the meaning (then the better version uses the word he meant).
   Each item is {"said": the exact words from SAID the change is about, a short stretch copied from SAID, not the whole answer,
                 "better": the same stretch with the fewest changes that make it clear, correct, natural spoken English, as it reads in "corrected". Keep his words and structure wherever they are fine. Never add facts, numbers or experience he did not say.
                 "why": a short note in Simplified Chinese}
   [] when nothing is worth changing.
 "fixed": one true/false per MARK, in order: true when, in SAID, he now gets across what BETTER says, clearly and correctly (other words are fine), or no longer makes that mistake; false when he makes the same mistake again or leaves the idea out. [] when there are no MARKS,
 "cefr": """ + CEFR_SPEC + """}

A transcript cannot show punctuation, capital letters or hesitation: never judge those, and ignore filler words like um unless there are so many they get in the way.
Do not mark down spelling variants of technical terms or numbers written as digits.
Any English you write must be correct English. Never write an incorrect English sentence as an example."""

REDO_INSTRUCTIONS = """You help a Chinese machine learning engineer practise spoken English for technical job interviews.
He answered an interview question, was given at most two changes to his English, and has just answered the same question again.
Only check whether he made those changes.

You get:
QUESTION: the question
MARKS: the changes, each a numbered pair: SAID was how he put it the first time, BETTER the better way
SAID: a speech-to-text transcript of his second answer

Reply with one JSON object only, no code fences:
{"fixed": one true/false per MARK, in order: true when, in SAID, he now gets across what BETTER says, clearly and correctly (other words are fine), or no longer makes that mistake; false when he makes the same mistake again or leaves the idea out,
 "note": one short sentence in Simplified Chinese on how the second answer went on those changes}

A transcript cannot show punctuation, capital letters or hesitation: never judge those, and ignore filler words like um."""

QUICK_INSTRUCTIONS = """You evaluate one short answer to a natural spoken technical interview question.
The answer should address the question in one or two sentences. Judge only whether it answers the question, not detailed technical correctness. Give at most two useful English corrections, keeping the speaker's wording and meaning. If the answer is off target, content_ok must be false. Return JSON only:
{"content_ok":true,"content_note":"one short Chinese sentence","overall":"one short Chinese sentence","corrected":"the full corrected answer","suggestions":[{"said":"exact words","better":"minimal correction","why":"简短中文说明"}],"fixed":[],"cefr":{"fluency":0,"coherence":0,"vocabulary":0,"grammar":0}}
If MARKS are present, include one true/false in fixed for each mark. Any English you write must be correct. Never invent facts.
"cefr" is """ + CEFR_SPEC + """
A short answer is what was asked for: do not mark it down for being short. REACTION is how many seconds he took to start speaking after the question ended; a quick, relevant start is a sign of fluency.
A transcript cannot show punctuation, capital letters or hesitation: never judge those."""


CEFR_ONLY_INSTRUCTIONS = """You rate the spoken English of a Chinese machine learning engineer practising for technical job interviews.
You get QUESTION (what he was asked), maybe RATE, LONG_PAUSES and REACTION (measured while he spoke), and SAID (a speech-to-text transcript of his answer).
Reply with one JSON object only, no code fences: {"cefr": """ + CEFR_SPEC + """}
A short answer to a short question is fine: do not mark it down for being short.
A transcript cannot show punctuation, capital letters or hesitation: never judge those, and ignore filler words like um unless there are so many they get in the way."""


def _marks_text(marks):
    if not marks:
        return "(none)"
    return "\n".join(f"{n}. SAID: {m.get('said') or '(not quoted)'}\n   BETTER: {m['better']}"
                     for n, m in enumerate(marks, 1))


def _question_line(question):
    """A slide card is judged as a design question about the part of the slide shown."""
    if question.get("kind") == "card":
        part = question.get("title", "") + (f" — {question['focus']}" if question.get("focus") else "")
        return "design", f"{question['text']} (The part of the slide being explained: {part})"
    return question["kind"], question["text"]


def _speech_lines(said, metrics):
    """What the page measured, for the fluency rating: rate, long pauses, time to the first word."""
    m = metrics or {}
    out = ""
    if m.get("speech_s") and said:
        out += f"RATE: {round(len(said.split()) / (m['speech_s'] / 60))} words per minute of speaking\n"
    if m.get("long_pauses") is not None:
        out += f"LONG_PAUSES: {m['long_pauses']} pauses of 2 seconds or more\n"
    if m.get("reaction_s") is not None:
        out += f"REACTION: {m['reaction_s']:.1f} seconds before he started speaking\n"
    return out


def answer_prompt(question, marks, said, metrics=None):
    points = "\n".join(f"{n}. {p}" for n, p in enumerate(question.get("points") or [], 1)) or "(none)"
    kind, text = _question_line(question)
    speech = _speech_lines(said, metrics)
    return (f"KIND: {kind}\nQUESTION: {text}\nPOINTS:\n{points}\n"
            f"MARKS:\n{_marks_text(marks)}\n{speech}SAID: {said}")


def redo_prompt(question, marks, said):
    return f"QUESTION: {_question_line(question)[1]}\nMARKS:\n{_marks_text(marks)}\nSAID: {said}"


def _bools(value, n):
    if not isinstance(value, list) or len(value) != n:
        raise JudgeError("a true/false list is missing or of the wrong length")
    return [1 if v is True or str(v).strip().lower() in ("true", "1", "yes") else 0 for v in value]


def parse_answer_reply(text, n_points, n_marks):
    """The level 4 judge's JSON, checked and clipped; raises JudgeError when unusable."""
    data = _json_object(text)
    ok = data.get("content_ok")
    if not isinstance(ok, bool):
        if str(ok).strip().lower() in ("true", "false"):
            ok = str(ok).strip().lower() == "true"
        else:
            raise JudgeError("content_ok missing")
    points = _bools(data.get("points"), n_points) if n_points else []
    fixed = _bools(data.get("fixed"), n_marks) if n_marks else []
    out = []
    for s in data.get("suggestions") or []:
        if not isinstance(s, dict):
            continue
        better = str(s.get("better") or "").strip()[:300]
        if better:
            out.append({"column": "language", "said": str(s.get("said") or "").strip()[:300],
                        "better": better, "why": str(s.get("why") or "").strip()[:200]})
    return {"content_ok": ok, "points": points, "fixed": fixed,
            "content_note": str(data.get("content_note") or "").strip()[:200],
            "overall": str(data.get("overall") or "").strip()[:300],
            "corrected": str(data.get("corrected") or "").strip()[:4000], "suggestions": out[:2],
            "cefr": parse_cefr(data.get("cefr"))}


def spoken_cue(verdict, passed=None, redo=False, marks=()):
    """One short coaching line to be read aloud after a Part 2 answer (DESIGN-HANDOFF,
    Feedback). Always English: the judge's notes are Chinese and the voice reads
    English. Built only from the verdict, so it never says more than the screen shows.
    A first answer names the one highest-priority correction; a second answer says how
    many of the marked changes came across. None when there is nothing to say."""
    if not verdict:
        return None
    if redo:
        n, total = sum(verdict.get("fixed") or []), len(marks)
        if not total:
            return None
        if n == total:
            return "You fixed it. Well done." if total == 1 else "You fixed both. Well done."
        if n:
            return f"You fixed {n} of the {total}. Look at the one that is still marked."
        return "Not fixed yet. Listen to the better version once more."
    suggestions = verdict.get("suggestions") or []
    if suggestions:
        return "One thing to work on. A more natural way to say it: " + suggestions[0]["better"]
    if passed:
        return "Good answer. Nothing important to change this time."
    return "Your English was clear. The main thing to work on is the content."


def parse_redo_reply(text, n_marks):
    data = _json_object(text)
    return {"fixed": _bools(data.get("fixed"), n_marks), "note": str(data.get("note") or "").strip()[:200]}
