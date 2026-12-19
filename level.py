"""The learner's estimated level on the CEFR scale (docs/UNITS.md, sections 59 and 61).

Every judged first answer carries four 0–100 scores from the judge (fluency, coherence,
vocabulary, grammar), anchored to CEFR bands. One result is either a Part 2 answer or a
Part 1 group (its answers averaged: one or two sentences each are too short to rate alone).
The estimate is the mean of the most recent results; its band is the level. Too few
results: no estimate. Pronunciation is not part of it yet."""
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


def _loads(text):
    try:
        return json.loads(text) if text else None
    except (TypeError, ValueError):
        return None


def _cefr(row):
    """A first answer's scores: from the judge's verdict, or given afterwards (the cefr column).
    A redo (right after the feedback) or an answer after a hint shows rehearsal, not level."""
    if row.get("try_no") != 1 or row.get("hint"):
        return None
    return parse_cefr(_loads(row.get("cefr"))) or parse_cefr((_loads(row.get("verdict")) or {}).get("cefr"))


def _mean(dicts):
    return {d: round(sum(x[d] for x in dicts) / len(dicts)) for d in DIMENSIONS}


def _score(dims):
    return round(sum(dims.values()) / len(dims))


def results(answer_rows, quick_rows=(), group_of=None, tests=()):
    """Oldest first: one per scored Part 2 first answer, one per Part 1 group answered on a day,
    one per baseline-test answer."""
    out = []
    for r in tests:
        c = parse_cefr(_loads(r.get("cefr")))
        if c:
            out.append({"kind": "test", "at": r.get("created_at") or "", "day": r.get("day"), "ref": r.get("question"),
                        "dims": c, "answers": 1})
    for r in answer_rows:
        c = _cefr(r)
        if c:
            out.append({"kind": "full", "at": r.get("created_at") or "", "day": r.get("day"), "ref": r.get("ref"),
                        "dims": c, "answers": 1})
    groups = {}
    for r in quick_rows:
        c = _cefr(r)
        if not c:
            continue
        g = (group_of(r.get("ref")) if group_of else None) or r.get("ref")
        groups.setdefault((r.get("day"), g), {"kind": "quick", "at": r.get("created_at") or "", "day": r.get("day"),
                                               "ref": g, "scores": []})["scores"].append(c)
    for res in groups.values():
        scores = res.pop("scores")
        out.append({**res, "dims": _mean(scores), "answers": len(scores)})
    out.sort(key=lambda x: x["at"])
    for res in out:
        res["score"] = _score(res["dims"])
    return out


def estimate(answer_rows, quick_rows=(), group_of=None, tests=()):
    """The estimate, or how many more results it needs."""
    scored = results(answer_rows, quick_rows, group_of, tests)
    recent = scored[-RECENT:]
    out = {"answers": len(scored), "needed": MIN_ANSWERS, "target": TARGET, "target_score": TARGET_SCORE,
           "bands": [{"level": n, "from": low} for n, low in BANDS], "dimension_names": DIMENSION_NAMES,
           "pronunciation_included": False}
    parts = {}
    for kind in ("quick", "full", "test"):
        mine = [r for r in scored if r["kind"] == kind][-RECENT:]
        if mine:
            sc = _score(_mean([r["dims"] for r in mine]))
            parts[kind] = {"score": sc, "level": band(sc), "results": len(mine)}
    out["parts"] = parts
    history = [{"day": r["day"], "ref": r["ref"], "kind": r["kind"], "score": r["score"], "level": band(r["score"])}
               for r in scored[-30:]]
    out["history"] = history
    if len(scored) < MIN_ANSWERS:
        return {**out, "ready": False}
    dims = _mean([r["dims"] for r in recent])
    score = _score(dims)
    level = band(score)
    first = scored[:RECENT]
    return {**out, "ready": True, "score": score, "level": level, "level_name": BAND_NAMES[level],
            "dimensions": dims, "based_on": len(recent), "to_target": max(0, TARGET_SCORE - score),
            "start_score": _score(_mean([r["dims"] for r in first])) if len(scored) > RECENT else None}


def unscored(answer_rows, test_rows):
    """Saved answers with a transcript that could be scored now: first answers without a hint
    and without scores, and baseline-test answers. [(source, id)], oldest first."""
    out = []
    for r in answer_rows:
        if r.get("kind") in ("answer", "quick") and r.get("transcript") and not _cefr(r) \
                and r.get("try_no") == 1 and not r.get("hint"):
            out.append(("answer", r["id"]))
    for r in test_rows:
        if r.get("transcript") and not parse_cefr(_loads(r.get("cefr"))):
            out.append(("assessment", r["id"]))
    return out


def pronunciation(rows):
    """Azure's read-aloud scores (shadowing), summarised; shown beside the CEFR estimate, not in it:
    there is no official mapping from these scores to CEFR."""
    if not rows:
        return None
    def avg(k):
        vals = [r[k] for r in rows if r.get(k) is not None]
        return round(sum(vals) / len(vals)) if vals else None
    return {"readings": len(rows), "accuracy": avg("accuracy"), "fluency": avg("fluency"), "prosody": avg("prosody"),
            "score": avg("score")}
