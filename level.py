"""The learner's estimated level on the CEFR scale (docs/UNITS.md, section 59).

Each judged first answer to a Part 2 question carries four 0–100 scores from the judge
(fluency, coherence, vocabulary, grammar), anchored to CEFR bands. The estimate is the
mean of the most recent answers; its band is the level. Too few answers: no estimate.
Pronunciation is not part of it yet (Part 2 answers are not scored by Azure)."""
import json

DIMENSIONS = ("fluency", "coherence", "vocabulary", "grammar")
DIMENSION_NAMES = {"fluency": "Fluency", "coherence": "Coherence", "vocabulary": "Vocabulary", "grammar": "Grammar"}
# lowest score of each band, highest band first
BANDS = (("C2", 90), ("C1", 75), ("B2", 60), ("B1", 40), ("A2", 0))
BAND_NAMES = {"A2": "Elementary", "B1": "Intermediate", "B2": "Upper intermediate", "C1": "Advanced", "C2": "Proficient"}
TARGET = "C1"
TARGET_SCORE = dict(BANDS)[TARGET]
RECENT = 5          # answers averaged
MIN_ANSWERS = 3     # fewer than this: still estimating


def band(score):
    for name, low in BANDS:
        if score >= low:
            return name
    return BANDS[-1][0]


def parse_cefr(value):
    """The judge's {"fluency": 68, ...}, checked; None when missing or unusable (never an error:
    an answer without a level estimate is still judged)."""
    if not isinstance(value, dict):
        return None
    out = {}
    for d in DIMENSIONS:
        try:
            v = int(round(float(value.get(d))))
        except (TypeError, ValueError):
            return None
        out[d] = max(0, min(100, v))
    return out


def _cefr(row):
    if row.get("try_no") != 1 or row.get("hint"):
        return None
    try:
        v = json.loads(row["verdict"]) if row.get("verdict") else None
    except (TypeError, ValueError):
        return None
    return parse_cefr((v or {}).get("cefr"))


def estimate(rows):
    """From answer_attempts rows (oldest first): the estimate, or how many answers it still needs.
    Only first answers without a hint count: a second answer comes right after the feedback."""
    scored = [(r, c) for r in rows if (c := _cefr(r))]
    recent = scored[-RECENT:]
    out = {"answers": len(scored), "needed": MIN_ANSWERS, "target": TARGET, "target_score": TARGET_SCORE,
           "bands": [{"level": n, "from": low} for n, low in BANDS], "dimension_names": DIMENSION_NAMES,
           "pronunciation_included": False}
    if len(scored) < MIN_ANSWERS:
        return {**out, "ready": False}
    dims = {d: round(sum(c[d] for _, c in recent) / len(recent)) for d in DIMENSIONS}
    score = round(sum(dims.values()) / len(dims))
    level = band(score)
    history = [{"day": r.get("day"), "ref": r.get("ref"), "score": round(sum(c.values()) / len(c))} for r, c in scored[-20:]]
    return {**out, "ready": True, "score": score, "level": level, "level_name": BAND_NAMES[level],
            "dimensions": dims, "based_on": len(recent), "to_target": max(0, TARGET_SCORE - score),
            "history": history}
