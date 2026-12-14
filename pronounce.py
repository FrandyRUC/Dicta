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


def arpabet_to_ipa(phones):
    """['AA2','B','L','AH0','G','EY1','SH','AH0','N'] → 'ˌɑːbləˈɡeɪʃən'.

    Secondary stress is shown the way learners' dictionaries show it: only
    before the main stress and not on the syllable right before it
    (ablation /əˈbleɪʃən/, accessed /ˈæksest/, but obligation /ˌɑːbləˈɡeɪʃən/).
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
    out = []
    for i, (base, _) in enumerate(parsed):
        if i in marks:
            out.append(marks[i])
        s = stress.get(i, 0)
        if base == "AH":
            out.append("ʌ" if s else "ə")
        elif base == "ER":
            out.append("ɝː" if s else "ɚ")
        elif base in ("IY", "UW") and not s and vowels and len(vowels) > 1:
            out.append("i" if base == "IY" else "u")    # happy, evaluate
        elif base in VOWELS:
            out.append(VOWELS[base])
        else:
            out.append(CONSONANTS.get(base, base.lower()))
    return "".join(out)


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
