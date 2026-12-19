"""Listen & Repeat: comparing what was said with the sentence (listening.py)."""
import listening as L

REF = "Let me clarify the requirements before discussing the architecture."


def statuses(result):
    return {(w["text"], w["status"]) for w in result["words"] if w["status"] != "correct"}


def test_exact_repeat_is_all_correct():
    r = L.evaluate(REF, "Let me clarify the requirements before discussing the architecture.")
    assert statuses(r) == set()
    assert r["metrics"]["word_accuracy"] == 100 and r["metrics"]["coverage"] == 100
    assert r["focus"] == []


def test_omission_substitution_and_insertion():
    r = L.evaluate(REF, "let me verify requirement before discuss the whole architecture")
    words = {w["text"] + str(w["i"]): w for w in r["words"]}
    assert words["clarify2"]["status"] == "substitution" and words["clarify2"]["heard"] == "verify"
    assert words["the3"]["status"] == "omission"
    assert words["requirements4"]["status"] == "correct"            # plural s is not a listening error
    assert words["discussing6"]["status"] == "substitution" and words["discussing6"]["heard"] == "discuss"
    assert r["insertions"] == [{"after": 7, "text": "whole"}]
    m = r["metrics"]
    assert (m["correct"], m["substitutions"], m["omissions"], m["insertions"]) == (6, 2, 1, 1)
    assert m["word_accuracy"] == round(100 * 6 / 9)


def test_contractions_numbers_hyphens_and_fillers_compare_equal():
    r = L.evaluate("I'd keep the top-5 candidates for multi-task training.",
                   "I would keep the top five candidates for, um, multitask training")
    assert statuses(r) == set()


def test_technical_term_heard_as_something_else_is_uncertain():
    r = L.evaluate("We combine the experts with MMoE.", "we combine the experts with mmo")
    term = r["words"][-1]
    assert term["status"] == "uncertain" and term["reason"] == "term"
    assert r["metrics"]["uncertain"] == 1 and r["metrics"]["word_accuracy"] == 100   # not counted either way


def test_sound_alike_substitution_is_uncertain_with_a_dictionary():
    r = L.evaluate("We track the metrics daily.", "we track the matrix daily",
                   comparer=lambda t, h: {"near": True})
    assert ("metrics", "uncertain") in statuses(r)
    plain = L.evaluate("We track the metrics daily.", "we track the matrix daily")
    assert ("metrics", "substitution") in statuses(plain)


def azure(words, **scores):
    """An Azure REST NBest[0]: scores and words at the top level."""
    return {**scores, "Words": [{"Word": w, "AccuracyScore": a, "ErrorType": e} for w, a, e in words]}


def test_pronunciation_evidence_turns_disagreement_into_uncertain():
    ref = "The model ranks the candidates."
    # transcript misses "ranks"; Azure heard it clearly → the recogniser is doubted
    detail = azure([("the", 95, "None"), ("model", 90, "None"), ("ranks", 88, "None"),
                    ("the", 92, "None"), ("candidates", 85, "None")], PronScore=88, AccuracyScore=90, FluencyScore=80)
    r = L.evaluate(ref, "the model the candidates", detail)
    ranks = r["words"][2]
    assert ranks["status"] == "uncertain" and ranks["reason"] == "pronunciation_disagrees"
    assert r["pronunciation"]["pron"] == 88
    # Azure agrees it was left out → a real omission
    detail2 = azure([("the", 95, "None"), ("model", 90, "None"), ("ranks", 0, "Omission"),
                     ("the", 92, "None"), ("candidates", 85, "None")], PronScore=70)
    assert L.evaluate(ref, "the model the candidates", detail2)["words"][2]["status"] == "omission"
    # another word heard where Azure found the word mispronounced: cannot tell listening from pronunciation
    detail3 = azure([("the", 95, "None"), ("model", 90, "None"), ("ranks", 35, "Mispronunciation"),
                     ("the", 92, "None"), ("candidates", 85, "None")])
    w = L.evaluate(ref, "the model franks the candidates", detail3)["words"][2]
    assert w["status"] == "uncertain" and w["reason"] == "listening_or_pronunciation"
    # another word heard and Azure says the reference word was not there → a real substitution
    detail4 = azure([("the", 95, "None"), ("model", 90, "None"), ("ranks", 0, "Omission"),
                     ("sorts", 80, "Insertion"), ("the", 92, "None"), ("candidates", 85, "None")])
    assert L.evaluate(ref, "the model sorts the candidates", detail4)["words"][2]["status"] == "substitution"


def test_sdk_shaped_words_and_spelled_out_abbreviations_are_read():
    ref = "We use MMoE today."
    detail = {"PronunciationAssessment": {"PronScore": 77},
              "Words": [{"Word": w, "PronunciationAssessment": {"AccuracyScore": a, "ErrorType": "None"}}
                        for w, a in (("we", 90), ("use", 90), ("m", 80), ("m", 60), ("o", 90), ("e", 90), ("today", 55))]}
    pa = L.pa_words(ref, detail)
    assert pa[2]["accuracy"] == 60 and pa[3]["accuracy"] == 55
    assert L.pa_scores(detail)["pron"] == 77
    assert L.azure_reference(ref) == "We use M M O E today."


def test_focus_is_at_most_two_and_names_content_words_first():
    detail = azure([(w, 90, "None") for w in "the model ranks the".split()] + [("candidates", 40, "None")])
    r = L.evaluate("The model ranks the candidates quickly.", "the model the candidates", detail)
    kinds = [f["kind"] for f in r["focus"]]
    assert len(r["focus"]) <= 2
    # "ranks" is uncertain (Azure heard it), so the listening note is about "quickly"; the pronunciation one about "candidates"
    assert kinds == ["omission", "pronunciation"]
    assert r["focus"][0]["text"] == "quickly" and r["focus"][1]["text"] == "candidates"


def test_weak_forms_and_dropped_chunks():
    r = L.evaluate("We want to rank the items for each user.", "we want rank items for each user")
    assert r["focus"][0]["kind"] == "weak_forms"
    r2 = L.evaluate("We want to rank the items for each user in real time.", "we want to rank the items")
    assert r2["focus"][0]["kind"] == "chunk" and r2["focus"][0]["text"] == "for each user in real time"


def test_sentences_levels_and_session_order():
    items = [
        {"id": "a", "example": "Let me think.", "section_title": "Interaction"},                # 3 words: level 1
        {"id": "b", "example": " ".join(["word"] * 20), "section_title": "Design"},              # ~7.7 s: level 2
        {"id": "c", "example": " ".join(["word"] * 40), "section_title": "Design"},              # ~15 s: level 3
        {"id": "d", "example": " ".join(["word"] * 80), "section_title": "Design"},              # too long for the MVP
        {"id": "e", "example": "Let me think.", "section_title": "Again"},                     # same sentence twice
        {"id": "f", "example": "Yes.", "section_title": "Interaction"},                         # too short
    ]
    pool = L.sentences(items)
    assert [(s["id"], s["level"]) for s in pool] == [("a", 1), ("b", 2), ("c", 3)]
    history = {"a": {"last_day": "2026-12-01", "last_accuracy": 90}, "c": {"last_day": "2026-12-02", "last_accuracy": 40}}
    assert [s["id"] for s in L.pick_session(pool, history)] == ["b", "c", "a"]   # new, then weakest
    assert [s["id"] for s in L.pick_session(pool, history, level=1)] == ["a"]
    assert [s["id"] for s in L.pick_session(pool, history, topic="Design")] == ["b", "c"]


def test_summary_uses_first_attempts_and_compares_retries():
    rows = [
        {"item_id": "a", "attempt_no": 1, "word_accuracy": 60, "replays": 2, "pron": 80,
         "result": {"words": [{"text": "ranks", "status": "omission"}], "focus": [{"kind": "omission", "text": "ranks"}]}},
        {"item_id": "a", "attempt_no": 2, "word_accuracy": 100, "replays": 0, "pron": 85, "result": {}},
        {"item_id": "b", "attempt_no": 1, "word_accuracy": 80, "replays": 0, "pron": None, "result": {}},
    ]
    s = L.summary(rows)
    assert (s["sentences"], s["first_accuracy"], s["replays_avg"], s["retry_gain"]) == (2, 70, 1.0, 40)
    assert s["missed_words"] == ["ranks"] and s["recommendation"]
