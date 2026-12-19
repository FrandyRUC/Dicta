"""Listen & Repeat (docs/LISTEN-AND-REPEAT.md): hear one sentence, say it back, see
what came through.

Everything here is free of Flask and of the network, so it can be tested with real
recogniser output:

- which sentences there are, their topic and difficulty (from the sentence library);
- the word-level comparison of what was said (the transcript) with the sentence;
- the merge with Azure's pronunciation assessment, which decides where the
  comparison is not trustworthy enough to call a learner error (uncertain);
- the numbers of one attempt, and at most two things to work on.

The transcript is the main evidence for listening: it comes from a recogniser that
was not told the sentence. Azure's pronunciation assessment is told the sentence,
so it is used only to doubt a mismatch, never to excuse one on its own.

Tokenising follows static/match.js, so a sentence is cut into the same units here
as on the sentence-practice pages.
"""

import re
from difflib import SequenceMatcher

WORD = re.compile(r"[A-Za-z0-9]+(?:['’\-][A-Za-z0-9]+)*")

# Contractions written out, so "I'd" and "I would" compare equal (as in match.js).
CONTRACTIONS = {
    "i'd": "i would", "i'm": "i am", "i've": "i have", "i'll": "i will",
    "we're": "we are", "we've": "we have", "we'd": "we would", "we'll": "we will",
    "you're": "you are", "they're": "they are", "it's": "it is", "that's": "that is",
    "there's": "there is", "here's": "here is", "what's": "what is", "let's": "let us",
    "don't": "do not", "doesn't": "does not", "didn't": "did not", "isn't": "is not",
    "aren't": "are not", "wasn't": "was not", "can't": "can not", "cannot": "can not",
    "won't": "will not", "shouldn't": "should not", "wouldn't": "would not",
}

# Recognisers write small numbers either way ("3" / "three").
NUMBERS = {
    "0": "zero", "1": "one", "2": "two", "3": "three", "4": "four", "5": "five", "6": "six",
    "7": "seven", "8": "eight", "9": "nine", "10": "ten", "11": "eleven", "12": "twelve",
    "13": "thirteen", "14": "fourteen", "15": "fifteen", "16": "sixteen", "17": "seventeen",
    "18": "eighteen", "19": "nineteen", "20": "twenty", "30": "thirty", "40": "forty",
    "50": "fifty", "60": "sixty", "70": "seventy", "80": "eighty", "90": "ninety",
}

# Small words said in their weak form in connected speech; dropping one is a
# different kind of miss from dropping a content word.
FUNCTION_WORDS = {
    "a", "an", "the", "and", "or", "but", "so", "if", "as", "at", "by", "for", "from", "in",
    "into", "of", "on", "to", "with", "is", "are", "was", "were", "be", "been", "am", "do",
    "does", "did", "not", "will", "would", "can", "could", "should", "have", "has", "had",
    "i", "we", "you", "they", "he", "she", "it", "its", "us", "me", "my", "our", "your",
    "their", "this", "that", "these", "those", "there", "then", "than", "just", "up",
    "i'd", "i'm", "i've", "i'll", "we're", "we've", "we'd", "we'll", "it's", "that's",
    "there's", "let's", "let", "don't", "doesn't", "didn't", "isn't", "aren't", "can't", "won't",
}

# Hesitation sounds some recognisers write out; never counted as extra words.
FILLERS = {"um", "uh", "er", "erm", "ah", "hmm", "mm", "uhm"}

# Speaking rate used to estimate a sentence's audio length before any audio exists:
# about 155 words a minute, natural North American speech.
WORDS_PER_SECOND = 2.6
# Levels by audio length (seconds), docs/LISTEN-AND-REPEAT.md section 5; the MVP has 1-3.
LEVELS = {1: (0, 5), 2: (5, 10), 3: (10, 20)}
LEVEL_NAMES = {1: "Clear, common phrases", 2: "Everyday connected speech", 3: "Longer clauses"}
SESSION_SIZE = 8                       # sentences in one session (about 5-8 minutes)

# Pronunciation evidence (Azure, 0-100)
PA_CLEAR = 70          # a word Azure assessed at or above this, without a miscue, was said clearly
PA_FOCUS = 70          # a reproduced word below this is worth a pronunciation note


def tokens(text):
    return WORD.findall(text or "")


def norm(word):
    return word.lower().replace("’", "'")


def is_technical(token):
    """An abbreviation or a name said letter by letter (MMoE, CTR), or anything with digits."""
    return bool(re.search(r"[A-Z].*[A-Z]", token) or re.search(r"\d", token))


def token_units(word):
    """One written word → the units compared: hyphens split, contractions written out,
    a possessive or plural s dropped, small numbers as words (match.js tokenUnits)."""
    w = norm(word)
    out = []
    for part in re.split(r"[-\s]+", CONTRACTIONS.get(w, w)):
        u = re.sub(r"'s$", "", part).replace("'", "")
        if len(u) > 3 and u.endswith("s") and not u.endswith("ss"):
            u = u[:-1]
        u = NUMBERS.get(u, u)
        if u:
            out.append(u)
    return out


def units(text):
    return [u for t in tokens(text) for u in token_units(t)]


def spoken_parts(tok):
    """How a technical token is said (match.js spokenParts): MMoE → M M O E,
    DeepFM → Deep F M, P99 → P 99."""
    parts = []
    for piece in re.split(r"[-‐]", tok):
        if not piece:
            continue
        if re.fullmatch(r"[A-Z]+(?:o[A-Z]+)+", piece):
            parts += list(piece.upper())
            continue
        if not re.search(r"[A-Z]{2}|\d", piece):
            parts.append(piece)
            continue
        plural = re.fullmatch(r"([A-Z]{2,})s", piece)
        if plural:
            parts += list(plural.group(1))
            continue
        for chunk in re.findall(r"[A-Z]{2,}(?![a-z])|[A-Z][a-z]+|[a-z]+|\d+|[A-Z]", piece):
            parts += list(chunk) if re.fullmatch(r"[A-Z]{2,}", chunk) else [chunk]
    return parts or [tok]


def azure_units(tok):
    if is_technical(tok):
        return [u for p in spoken_parts(tok) for u in token_units(p)]
    return token_units(tok)


def azure_reference(text):
    """The sentence as Azure should expect to hear it: abbreviations spelled out."""
    return WORD.sub(lambda m: " ".join(spoken_parts(m.group(0))) if is_technical(m.group(0)) else m.group(0),
                    text)


# ---------- sentences ----------

def estimate_seconds(text):
    return round(len(tokens(text)) / WORDS_PER_SECOND, 1)


def level_of(seconds):
    for level, (low, high) in LEVELS.items():
        if low <= seconds < high:
            return level
    return None                        # longer than the MVP's levels


def sentences(items):
    """The sentence library's example sentences that fit Levels 1-3, one per sentence
    (the same sentence under two expressions is offered once)."""
    out, seen = [], set()
    for i in items:
        text = (i.get("example") or "").strip()
        key = text.lower()
        if not text or key in seen:
            continue
        seconds = estimate_seconds(text)
        level = level_of(seconds)
        if level is None or len(tokens(text)) < 3:
            continue
        seen.add(key)
        out.append({"id": i["id"], "text": text, "topic": i.get("section_title") or "",
                    "section": i.get("section"), "level": level, "seconds": seconds})
    return out


def pick_session(pool, history, level=None, topic=None, size=SESSION_SIZE):
    """Sentences for one session: new ones first, then those whose last first-attempt
    accuracy was lowest, then the rest by how long ago they were practised.
    `history`: {sentence id: {"last_day": iso, "last_accuracy": float or None}}."""
    cands = [s for s in pool if (level is None or s["level"] == level) and (not topic or s["topic"] == topic)]

    def rank(s):
        h = history.get(s["id"])
        if not h:
            return (0, 0, "", s["level"], s["id"])
        acc = h.get("last_accuracy")
        return (1, acc if acc is not None else 101, h.get("last_day") or "", s["level"], s["id"])
    return sorted(cands, key=rank)[:size]


# ---------- comparing what was said with the sentence ----------

def _split_joined(heard, target):
    """A heard word the recogniser wrote as one where the sentence has two
    ("multitask" for "multi-task") is split back into the sentence's units."""
    joined = {}
    for i in range(len(target)):
        for n in (2, 3):
            if i + n <= len(target):
                parts = [t["u"] for t in target[i:i + n]]
                joined.setdefault("".join(parts), parts)
    out = []
    for h in heard:
        out += joined.get(h, [h])
    return out


def _join_pieces(heard, joinable):
    """Recogniser pieces that spell a unit of the sentence ("m m o e" → "mmoe")."""
    if not joinable:
        return heard
    out, i = [], 0
    while i < len(heard):
        for n in range(min(5, len(heard) - i), 1, -1):
            s = "".join(heard[i:i + n])
            if s in joinable:
                out.append(s)
                i += n
                break
        else:
            out.append(heard[i])
            i += 1
    return out


def _sub_cost(a, b):
    """Replacing one word by another costs less the more alike they are, so
    "discuss" lines up with "discussing" rather than with a small word next to it."""
    if a == b:
        return 0.0
    return 0.5 + 0.5 * (1 - SequenceMatcher(None, a, b).ratio())


def _align(ref, hyp):
    """Word-level edit-distance alignment: [(op, ref index or None, hyp index or None)],
    op one of "match", "sub", "del" (said nothing for it), "ins" (said extra)."""
    n, m = len(ref), len(hyp)
    dp = [[0.0] * (m + 1) for _ in range(n + 1)]
    for i in range(n + 1):
        dp[i][0] = float(i)
    for j in range(m + 1):
        dp[0][j] = float(j)
    for i in range(1, n + 1):
        for j in range(1, m + 1):
            dp[i][j] = min(dp[i - 1][j - 1] + _sub_cost(ref[i - 1], hyp[j - 1]),
                           dp[i - 1][j] + 1, dp[i][j - 1] + 1)
    ops, i, j = [], n, m
    eq = lambda a, b: abs(a - b) < 1e-9
    while i > 0 or j > 0:
        if i > 0 and j > 0 and eq(dp[i][j], dp[i - 1][j - 1] + _sub_cost(ref[i - 1], hyp[j - 1])):
            ops.append(("match" if ref[i - 1] == hyp[j - 1] else "sub", i - 1, j - 1)); i -= 1; j -= 1
        elif i > 0 and eq(dp[i][j], dp[i - 1][j] + 1):
            ops.append(("del", i - 1, None)); i -= 1
        else:
            ops.append(("ins", None, j - 1)); j -= 1
    return ops[::-1]


def compare(reference, transcript):
    """Each word of the sentence: correct, substitution (something else heard in its
    place), omission (nothing heard for it); and the extra words heard (insertions).
    Technical terms with something heard in their place are uncertain: recognisers
    cannot spell model names."""
    toks = tokens(reference)
    target = []
    for w, tok in enumerate(toks):
        tech = is_technical(tok)
        for u in token_units(tok):
            target.append({"u": u, "w": w, "tech": tech})
    joinable = {t["u"] for t in target if t["tech"] or len(t["u"]) >= 6}
    heard_toks = tokens(transcript)
    said = [u for u in units(transcript) if u not in FILLERS]
    heard = _join_pieces(_split_joined(said, target), joinable)
    ops = _align([t["u"] for t in target], heard)

    unit_state = [None] * len(target)       # match | sub | del
    unit_heard = [[] for _ in target]
    insertions = []                         # {"after": word index (-1 before the first), "text"}
    last_w = -1
    for op, ri, hi in ops:
        if ri is not None:
            unit_state[ri] = op
            last_w = target[ri]["w"]
            if hi is not None and op == "sub":
                unit_heard[ri].append(heard[hi])
        else:
            if insertions and insertions[-1]["after"] == last_w:
                insertions[-1]["text"] += " " + heard[hi]
            else:
                insertions.append({"after": last_w, "text": heard[hi]})

    words = []
    for w, tok in enumerate(toks):
        idx = [k for k, t in enumerate(target) if t["w"] == w]
        states = [unit_state[k] for k in idx]
        said = " ".join(h for k in idx for h in unit_heard[k])
        if all(s == "match" for s in states):
            status = "correct"
        elif all(s == "del" for s in states):
            status = "omission"
        else:
            status = "substitution"
        entry = {"i": w, "text": tok, "status": status}
        if status == "substitution":
            entry["heard"] = said or None
            if is_technical(tok):
                entry.update(status="uncertain", reason="term")
        words.append(entry)
    return {"words": words, "insertions": insertions, "heard_words": len(heard_toks)}


# ---------- Azure pronunciation assessment ----------

def _pa(w):
    """Azure puts the scores on the word itself (REST) or under PronunciationAssessment (SDK)."""
    inner = w.get("PronunciationAssessment")
    return inner if isinstance(inner, dict) else w


def pa_words(reference, detail):
    """Azure's assessed words mapped onto the sentence's words:
    {word index: {"error": None|Omission|Mispronunciation, "accuracy": float or None}}.
    The sentence was sent with abbreviations spelled out, so it is compared unit by unit."""
    if not detail:
        return {}
    words = [w for w in detail.get("Words") or [] if _pa(w).get("ErrorType") != "Insertion"]
    target, owner_t = [], []
    for wi, tok in enumerate(tokens(reference)):
        for u in azure_units(tok):
            target.append(u)
            owner_t.append(wi)
    az, owner_a = [], []
    for k, w in enumerate(words):
        for u in token_units(re.sub(r"[^A-Za-z0-9'’\-]", "", str(w.get("Word") or ""))):
            az.append(u)
            owner_a.append(k)
    out = {}
    for op, ri, hi in _align(target, az):
        if op != "match":
            continue
        w = words[owner_a[hi]]
        p = _pa(w)
        acc = p.get("AccuracyScore")
        err = p.get("ErrorType") or "None"
        cur = out.setdefault(owner_t[ri], {"error": None, "accuracy": None, "omitted_units": 0, "units": 0})
        cur["units"] += 1
        if err == "Omission":
            cur["omitted_units"] += 1
        elif err == "Mispronunciation":
            cur["error"] = "Mispronunciation"
        if isinstance(acc, (int, float)) and err != "Omission":
            cur["accuracy"] = acc if cur["accuracy"] is None else min(cur["accuracy"], acc)
    for v in out.values():
        if v["units"] and v["omitted_units"] == v["units"]:
            v["error"] = "Omission"
        del v["omitted_units"], v["units"]
    return out


def pa_scores(detail):
    """The sentence-level pronunciation numbers worth showing (0-100, or None)."""
    if not detail:
        return None
    p = _pa(detail)

    def num(k):
        v = p.get(k)
        return round(v) if isinstance(v, (int, float)) else None
    out = {"pron": num("PronScore"), "accuracy": num("AccuracyScore"), "fluency": num("FluencyScore"),
           "prosody": num("ProsodyScore")}
    return out if any(v is not None for v in out.values()) else None


# ---------- one attempt ----------

def _near(comparer, target, heard):
    if not comparer or not heard or len(heard.split()) != 1:
        return False
    try:
        c = comparer(target, heard)
    except Exception:            # a dictionary problem never decides a result
        return False
    return bool(c and c.get("near"))


def evaluate(reference, transcript, detail=None, comparer=None):
    """The full result of one attempt.

    reference: the sentence; transcript: what the recogniser (not told the sentence)
    heard; detail: Azure's pronunciation assessment (NBest[0]) or None;
    comparer(target, heard) → {"near": bool} or None, the dictionary's sound check.

    A mismatch is uncertain, never an error, when the evidence disagrees:
    - Azure heard the word clearly although the transcript has something else or nothing;
    - Azure found the word said but mispronounced or unclear where the transcript has
      another word (a listening miss or a pronunciation problem: cannot tell which);
    - the heard word sounds almost the same (matrix / metrics);
    - a technical term (see compare)."""
    c = compare(reference, transcript)
    pa = pa_words(reference, detail)
    for w in c["words"]:
        p = pa.get(w["i"])
        if p and p.get("accuracy") is not None:
            w["pron"] = round(p["accuracy"])
        if w["status"] == "omission" and p and p["error"] != "Omission":
            if p["error"] == "Mispronunciation" or (p["accuracy"] or 0) >= PA_CLEAR:
                w.update(status="uncertain", reason="pronunciation_disagrees")
        elif w["status"] == "substitution":
            if p and p["error"] is None and (p["accuracy"] or 0) >= PA_CLEAR:
                w.update(status="uncertain", reason="pronunciation_disagrees")
            elif p and p["error"] != "Omission":       # mispronounced, or said but unclear
                w.update(status="uncertain", reason="listening_or_pronunciation")
            elif _near(comparer, w["text"], w.get("heard")):
                w.update(status="uncertain", reason="sounds_like")

    words = c["words"]
    n = len(words)
    count = {s: sum(1 for w in words if w["status"] == s) for s in ("correct", "substitution", "omission", "uncertain")}
    inserted = sum(len(x["text"].split()) for x in c["insertions"])
    confident = n - count["uncertain"]
    metrics = {
        "reference_words": n,
        "correct": count["correct"],
        "substitutions": count["substitution"],
        "omissions": count["omission"],
        "uncertain": count["uncertain"],
        "insertions": inserted,
        # correct ÷ words that could be judged; uncertain words are not counted either way
        "word_accuracy": round(100 * count["correct"] / confident) if confident else None,
        "coverage": round(100 * (n - count["omission"]) / n) if n else None,
        "omission_rate": round(100 * count["omission"] / n) if n else None,
        "substitution_rate": round(100 * count["substitution"] / n) if n else None,
        "insertion_rate": round(100 * inserted / n) if n else None,
    }
    result = {"words": words, "insertions": c["insertions"], "metrics": metrics,
              "pronunciation": pa_scores(detail)}
    result["focus"] = focus(words, bool(pa) or result["pronunciation"] is not None)
    return result


def _is_function(tok):
    return norm(tok) in FUNCTION_WORDS


def focus(words, has_pron):
    """At most two things to work on: one about listening, one about pronunciation
    (or a second listening one when there is no pronunciation evidence).
    Uncertain words are never named as mistakes."""
    out = []
    errs = [w for w in words if w["status"] in ("omission", "substitution")]
    content = [w for w in errs if not _is_function(w["text"])]
    # a run of three or more words left out: a whole chunk did not come through
    run, best = [], []
    for w in words:
        run = run + [w] if w["status"] == "omission" else []
        if len(run) > len(best):
            best = run
    listening = []
    if len(best) >= 3:
        span = " ".join(w["text"] for w in best)
        listening.append({"kind": "chunk", "words": [w["i"] for w in best], "text": span,
                          "note": f"「{span}」这一段没有复述出来。句子长的时候，中间和后半段最容易丢，重听时专门留意这一段。"})
        content = [w for w in content if w["i"] not in {x["i"] for x in best}]
    for w in content:
        if w["status"] == "substitution" and w.get("heard"):
            note = (f"「{w['text']}」这里听成 / 说成了「{w['heard']}」。可能是这个词在连读里没听出来，"
                    "单独听一下这个词，再回到整句里听它。")
        else:
            note = f"「{w['text']}」没有复述出来。可能是这个词不熟，或者在自然语速里被带过去了。"
        listening.append({"kind": w["status"], "words": [w["i"]], "text": w["text"], "heard": w.get("heard"), "note": note})
    small = [w for w in errs if _is_function(w["text"])]
    if small and not listening:
        names = "」「".join(dict.fromkeys(w["text"] for w in small[:3]))
        listening.append({"kind": "weak_forms", "words": [w["i"] for w in small], "text": names,
                          "note": f"小词「{names}」没有出来。自然语速里这类词会弱读（比如 to 读成 /tə/），"
                                  "听的时候容易被吞掉，复述时也容易漏。"})
    if listening:
        out.append(listening[0])
    if has_pron:
        weak = [w for w in words if w["status"] == "correct" and w.get("pron") is not None
                and w["pron"] < PA_FOCUS and not is_technical(w["text"]) and not _is_function(w["text"])]
        if weak:
            w = min(weak, key=lambda x: x["pron"])
            out.append({"kind": "pronunciation", "words": [w["i"]], "text": w["text"], "accuracy": w["pron"],
                        "note": f"「{w['text']}」复述出来了，但发音准确度只有 {w['pron']}，是这句里最不清楚的词。"})
    if len(out) < 2 and len(listening) > 1:
        out.append(listening[1])
    return out[:2]


def summary(rows):
    """One session's summary from its attempts (dicts with item_id, attempt_no,
    word_accuracy, replays, result): first submissions only for listening accuracy."""
    firsts = {}
    retries = {}
    for r in rows:
        if r["attempt_no"] == 1:
            firsts.setdefault(r["item_id"], r)
        else:
            retries[r["item_id"]] = r            # the latest retry
    accs = [r["word_accuracy"] for r in firsts.values() if r["word_accuracy"] is not None]
    replays = [r["replays"] for r in firsts.values() if r["replays"] is not None]
    missed = {}
    pron_words = {}
    kinds = {}
    for r in firsts.values():
        res = r.get("result") or {}
        for w in res.get("words", []):
            if w["status"] in ("omission", "substitution") and not _is_function(w["text"]):
                missed[norm(w["text"])] = missed.get(norm(w["text"]), 0) + 1
        for f in res.get("focus", []):
            kinds[f["kind"]] = kinds.get(f["kind"], 0) + 1
            if f["kind"] == "pronunciation":
                pron_words[f["text"]] = f.get("accuracy")
    improved = []
    for item_id, r in retries.items():
        f = firsts.get(item_id)
        if f and f["word_accuracy"] is not None and r["word_accuracy"] is not None:
            improved.append(r["word_accuracy"] - f["word_accuracy"])
    pron = [r["pron"] for r in firsts.values() if r.get("pron") is not None]
    return {
        "sentences": len(firsts),
        "first_accuracy": round(sum(accs) / len(accs)) if accs else None,
        "judged": len(accs),
        "replays_avg": round(sum(replays) / len(replays), 1) if replays else None,
        "retried": len(improved),
        "retry_gain": round(sum(improved) / len(improved)) if improved else None,
        "pron_avg": round(sum(pron) / len(pron)) if pron else None,
        "missed_words": sorted(missed, key=lambda w: (-missed[w], w))[:5],
        "pron_words": list(pron_words)[:3],
        "recommendation": recommend(kinds, accs, replays),
    }


def recommend(kinds, accs, replays):
    """One focus for next time, from what came up most."""
    if not accs:
        return "这次没有能判断的复述。下次说得清楚、完整一点，就能看到结果。"
    listening = {k: v for k, v in kinds.items() if k != "pronunciation"}
    if listening:
        top = max(listening, key=listening.get)
        return {
            "chunk": "句子中间和后半段容易整段丢。下次先听一遍抓结构，再听一遍补细节，然后再录。",
            "weak_forms": "小词（to、the、of 这类弱读）漏得最多。听的时候注意词和词之间被吞掉的音。",
            "omission": "有内容词没复述出来。下次复述前，先在心里把句子的几个关键词按顺序过一遍。",
            "substitution": "有词听成了别的词。点开反馈里的 🔊 单独听这些词，再回到整句里听。",
        }.get(top, "")
    if kinds.get("pronunciation"):
        return "听得很准；这次值得练的是发音，尤其是反馈里标出的词。"
    avg_replays = sum(replays) / len(replays) if replays else 0
    if avg_replays >= 2:
        return "复述很准。下一步：试着少重听一两次再开口。"
    return "复述很准。可以换更长一级的句子了。"
