"""Chinese translation of each example sentence, made once and kept in SQLite.

Uses the judging model's provider (llm.py): OpenAI's Responses API or Claude.
"""

import json
import threading

from tts import TTSError, _post, _with_retries
import llm

INSTRUCTIONS = (
    "You translate English sentences that a machine learning engineer says in a "
    "system design interview into natural, fluent Simplified Chinese, the way a "
    "Chinese engineer would say the same thing to a colleague. Keep technical terms "
    "that Chinese engineers normally leave in English (for example A/B test, embedding, "
    "baseline, CTR, latency) in English. Reply with the translation only: no quotes, "
    "no notes, no pinyin."
)

_locks = {}
_locks_guard = threading.Lock()


class TranslationError(Exception):
    pass


def _output_text(body):
    """The text of a Responses API reply."""
    if isinstance(body.get("output_text"), str) and body["output_text"].strip():
        return body["output_text"].strip()
    parts = []
    for item in body.get("output") or []:
        if item.get("type") != "message":
            continue
        for c in item.get("content") or []:
            if c.get("type") == "output_text":
                parts.append(c.get("text", ""))
    return "".join(parts).strip()


def openai_text(text, key, model, instructions):
    """One reply from the OpenAI Responses API."""
    payload = {"model": model, "instructions": instructions, "input": text}
    try:
        raw = _with_retries(lambda: _post(
            "https://api.openai.com/v1/responses",
            json.dumps(payload).encode("utf-8"),
            {"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
            timeout=60,
        ))
    except TTSError as exc:
        raise TranslationError(str(exc)) from exc
    out = _output_text(json.loads(raw))
    if not out:
        raise TranslationError("empty reply")
    return out


def openai_translate(text, key, model):
    return openai_text(text, key, model, INSTRUCTIONS)


def anthropic_translate(text, key, model):
    try:
        return _with_retries(lambda: llm.anthropic_text(text, key, model, INSTRUCTIONS, timeout=60, max_tokens=1000))
    except TTSError as exc:
        raise TranslationError(str(exc)) from exc


class Translator:
    """`call` is used whatever the provider when given (tests); otherwise the provider's own."""

    def __init__(self, config, store, call=None):
        self.config = config
        self.store = store
        self._call = call

    @property
    def call(self):
        if self._call:
            return self._call
        return anthropic_translate if llm.provider(self.config) == "anthropic" else openai_translate

    @call.setter
    def call(self, fn):
        self._call = fn

    @property
    def enabled(self):
        return bool(llm.key(self.config))

    @property
    def model(self):
        c = self.config
        return c.ANTHROPIC_FAST_MODEL if llm.provider(c) == "anthropic" else c.OPENAI_TEXT_MODEL

    def translate(self, text):
        """Cached translation of `text`; calls the model the first time only."""
        cached = self.store.translation(text)
        if cached:
            return cached
        if not self.enabled:
            raise TranslationError("no key for the translation model")
        with _locks_guard:
            lock = _locks.setdefault(text, threading.Lock())
        with lock:  # two requests for the same sentence make one call
            cached = self.store.translation(text)
            if cached:
                return cached
            zh = self.call(text, llm.key(self.config), self.model)
            self.store.save_translation(text, zh, self.model)
            return zh
