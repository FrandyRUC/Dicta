"""The monthly assessment: three fixed questions, answered from scratch.

The questions are not in the expression bank and are never practised, so the
results show whether the user can put an answer together in English, not how
well the bank has been memorised. Keep the set fixed: results are only
comparable within one set (QUESTION_SET is stored with every answer).
"""

QUESTION_SET = "v1"

QUESTIONS = [
    {"id": "design", "kind": "开放设计题", "limit_s": 180,
     "text": "Let's design a notification ranking system for a short-video app. Walk me through how you'd approach it."},
    {"id": "judgement", "kind": "临场判断题", "limit_s": 120,
     "text": "Your new ranking model improved offline AUC, but after launch, watch time dropped. What would you do?"},
    {"id": "experience", "kind": "经历题", "limit_s": 120,
     "text": "Tell me about a time a model didn't work as expected in production. What happened, and what did you do?"},
]

QUESTION_IDS = {q["id"] for q in QUESTIONS}


def measures(row):
    """Fluency measures of one answer, from what was stored.

    speech_s is the span from the first to the last sound of speech, pauses
    included; speech rate over it is the usual fluency measure. Mean length of
    run is words per stretch between pauses of half a second or more."""
    speech_s = row.get("speech_s") or 0
    words = row.get("words")
    pauses = row.get("pauses") or 0
    minutes = speech_s / 60 if speech_s else 0
    return {
        "wpm": round(words / minutes) if words is not None and minutes else None,
        "pauses_per_min": round(pauses / minutes, 1) if minutes else None,
        "mean_run": round(words / (pauses + 1), 1) if words is not None else None,
    }
