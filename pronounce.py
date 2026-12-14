"""IPA for single words, shown in word drill.

Ordinary words come from the CMU Pronouncing Dictionary (vendor/cmudict,
American English), converted to IPA with stress marks. Words it does not
have, such as model names (DeepFM, MMoE), are asked of the OpenAI model once
and kept in the database.
"""

import gzip
import re
import threading
from pathlib import Path

from translate import TranslationError, openai_text

DICT_PATH = Path(__file__).parent / "vendor" / "cmudict" / "cmudict.dict.gz"

VOWELS = {
    "AA": "ɑː", "AE": "æ", "AO": "ɔː", "AW": "aʊ", "AY": "aɪ", "EH": "e", "EY": "eɪ",
    "IH": "ɪ", "IY": "iː", "OW": "oʊ", "OY": "ɔɪ", "UH": "ʊ", "UW": "uː",
}
CONSONANTS = {
    "B": "b", "CH": "tʃ", "D": "d", "DH": "ð", "F": "f", "G": "ɡ", "HH": "h", "JH": "dʒ",
    "K": "k", "L": "l", "M": "m", "N": "n", "NG": "ŋ", "P": "p", "R": "r", "S": "s",
    "SH": "ʃ", "T": "t", "TH": "θ", "V": "v", "W": "w", "Y": "j", "Z": "z", "ZH": "ʒ",
}
# Consonant clusters that can start an English syllable: the stress mark goes
# before the longest one in front of a stressed vowel ("ob-li-GA-tion": ˈɡeɪ).
ONSETS = {tuple(c.split()) for c in (
    "P R|P L|B R|B L|T R|D R|K R|K L|G R|G L|F R|F L|TH R|SH R|TH W|"
    "S P|S T|S K|S M|S N|S L|S W|S F|S P R|S P L|S T R|S K R|S K L|S K W|"
    "T W|D W|K W|G W|P Y|B Y|K Y|G Y|F Y|V Y|M Y|HH Y|S K Y|S P Y"
).split("|")} | {(c,) for c in CONSONANTS if c != "NG"}

INSTRUCTIONS = (
    "Give the General American IPA transcription of this word or term as a machine "
    "learning engineer says it in English. Mark primary stress with ˈ and secondary "
    "with ˌ before the syllable. An acronym normally said letter by letter is "
    "transcribed letter by letter. Reply with the transcription only, between slashes, "
    "for example /ˈmetrɪks/."
)


def _phone(p):
    base, stress = re.match(r"([A-Z]+)(\d?)", p).groups()
    return base, (int(stress) if stress else None)


def arpabet_to_ipa(phones, parts=False):
    """['AA2','B','L','AH0','G','EY1','SH','AH0','N'] → 'ˌɑːbləˈɡeɪʃən'.

    Secondary stress is shown the way learners' dictionaries show it: only
    before the main stress and not on the syllable right before it
    (ablation /əˈbleɪʃən/, accessed /ˈæksest/, but obligation /ˌɑːbləˈɡeɪʃən/).
    With parts=True, a list with one IPA piece per phone.
    """
    parsed = [_phone(p) for p in phones]
    vowels = [i for i, (_, s) in enumerate(parsed) if s is not None]
    primary = next((k for k, v in enumerate(vowels) if parsed[v][1] == 1), None)
    stress = {}                       # phone index → 0, 1 or 2 as shown
    for k, v in enumerate(vowels):
        s = parsed[v][1]
        if s == 2 and (primary is None or k >= primary - 1):
            s = 0
        stress[v] = s
    marks = {}
    if len(vowels) > 1:               # one-syllable words carry no stress mark
        prev = -1
        for v in vowels:
            if stress[v] in (1, 2):
                cons = [b for b, _ in parsed[prev + 1:v]]
                k = 0
                for n in range(len(cons), 0, -1):
                    if tuple(cons[-n:]) in ONSETS:
                        k = n
                        break
                marks[v - k] = "ˈ" if stress[v] == 1 else "ˌ"
            prev = v
    out = []                          # one piece per phone, stress mark included
    for i, (base, _) in enumerate(parsed):
        s = stress.get(i, 0)
        if base == "AH":
            sound = "ʌ" if s else "ə"
        elif base == "ER":
            sound = "ɝː" if s else "ɚ"
        elif base in ("IY", "UW") and not s and vowels and len(vowels) > 1:
            sound = "i" if base == "IY" else "u"    # happy, evaluate
        elif base in VOWELS:
            sound = VOWELS[base]
        else:
            sound = CONSONANTS.get(base, base.lower())
        out.append(marks.get(i, "") + sound)
    return out if parts else "".join(out)


def _base(p):
    return re.sub(r"\d", "", p)


def phone_diff(target, heard):
    """Edit distance between two phone lists (stress ignored), and the target
    phones involved: substituted or missing ones, or the one next to an
    extra sound."""
    a, b = [_base(p) for p in target], [_base(p) for p in heard]
    n, m = len(a), len(b)
    d = [[0] * (m + 1) for _ in range(n + 1)]
    for i in range(n + 1):
        d[i][0] = i
    for j in range(m + 1):
        d[0][j] = j
    for i in range(1, n + 1):
        for j in range(1, m + 1):
            d[i][j] = min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] != b[j - 1]))
    marked, i, j = set(), n, m
    while i > 0 or j > 0:
        if i > 0 and j > 0 and d[i][j] == d[i - 1][j - 1] + (a[i - 1] != b[j - 1]):
            if a[i - 1] != b[j - 1]:
                marked.add(i - 1)          # said differently
            i, j = i - 1, j - 1
        elif i > 0 and d[i][j] == d[i - 1][j] + 1:
            marked.add(i - 1)              # left out (rolled → road: the /l/)
            i -= 1
        else:
            marked.add(min(i, n - 1))      # an extra sound: mark where it went in
            j -= 1
    return d[n][m], marked


def near_miss(distance, target_len):
    """Close, not a different word: one sound off, or up to a third of the
    sounds in longer words (high-order heard as "high odor": 2 of 6)."""
    return 1 <= distance <= max(1, target_len // 3)


class Dictionary:
    """The CMU dictionary, loaded on first use (about half a second)."""

    def __init__(self, path=DICT_PATH):
        self.path = path
        self._words = None
        self._lock = threading.Lock()

    def _load(self):
        words = {}
        with gzip.open(self.path, "rt", encoding="utf-8") as f:
            for line in f:
                line = line.split("#", 1)[0].strip()
                if not line:
                    continue
                word, *phones = line.split()
                if "(" in word:          # word(2): alternative pronunciation
                    continue
                words.setdefault(word, phones)
        return words

    def phones(self, word):
        if self._words is None:
            with self._lock:
                if self._words is None:
                    self._words = self._load() if self.path.exists() else {}
        return self._words.get(word.lower())


class PhoneCompare:
    """How close a heard word is to the target, by their dictionary phones."""

    def __init__(self, dictionary=None):
        self.dictionary = dictionary or Dictionary()

    def _parts(self, text):
        """Phones and IPA pieces of a word or a few words; hyphenated words and
        phrases are looked up part by part (high-order = high + order).
        None if any part is not in the dictionary."""
        words = [w for w in re.split(r"[\s\-]+", text.strip().lower().replace("’", "'")) if w]
        words = [w.strip(".,!?;:") for w in words]
        phones, pieces = [], []
        for w in filter(None, words):
            ph = self.dictionary.phones(w)
            if not ph:
                return None
            phones += ph
            pieces += arpabet_to_ipa(ph, parts=True)
        return (phones, pieces) if phones else None

    def compare(self, target, heard):
        t, h = self._parts(target), self._parts(heard)
        if not t or not h:
            return None                     # can't tell: not judged
        (tp, pieces), (hp, _) = t, h
        dist, marked = phone_diff(tp, hp)
        return {
            "target": target, "distance": dist,
            "near": dist > 0 and near_miss(dist, len(tp)),
            "short": len(tp) <= 3,          # too short for the recogniser to be sure
            "segments": [{"text": s, "bad": i in marked} for i, s in enumerate(pieces)],
        }


class Pronouncer:
    def __init__(self, config, store, dictionary=None, call=openai_text):
        self.config = config
        self.store = store
        self.dictionary = dictionary or Dictionary()
        self.call = call

    def ipa(self, word):
        """{'ipa': '/ræn/', 'source': 'cmu' | 'model'} or None."""
        w = word.strip().lower().replace("’", "'")
        phones = self.dictionary.phones(w)
        if phones:
            return {"ipa": f"/{arpabet_to_ipa(phones)}/", "source": "cmu"}
        # hyphenated words the dictionary has part by part (high-order, long-term)
        parts = [x for x in w.split("-") if x]
        if len(parts) > 1 and all(self.dictionary.phones(x) for x in parts):
            return {"ipa": "/" + "".join(arpabet_to_ipa(self.dictionary.phones(x)) for x in parts) + "/",
                    "source": "cmu"}
        cached = self.store.pronunciation(w)
        if cached:
            return {"ipa": cached, "source": "model"}
        if not self.config.OPENAI_API_KEY:
            return None
        reply = self.call(word.strip(), self.config.OPENAI_API_KEY,
                          self.config.OPENAI_TEXT_MODEL, INSTRUCTIONS)
        m = re.search(r"/[^/\n]{1,60}/", reply)
        if not m:
            raise TranslationError(f"no IPA in reply: {reply[:60]}")
        self.store.save_pronunciation(w, m.group(0), self.config.OPENAI_TEXT_MODEL)
        return {"ipa": m.group(0), "source": "model"}
