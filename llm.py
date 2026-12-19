"""Which language model judges and translates, and one call to it.

OpenAI (the Responses API) or Anthropic's Claude (the Messages API), chosen by
JUDGE_PROVIDER; "auto" takes Claude when ANTHROPIC_API_KEY is set. Both return the
reply text or raise TTSError (the shared HTTP error, with the status code)."""

import json

from tts import TTSError, _post

ANTHROPIC_URL = "https://api.anthropic.com/v1/messages"
ANTHROPIC_VERSION = "2023-06-01"


def provider(config):
    p = (getattr(config, "JUDGE_PROVIDER", "auto") or "auto").lower()
    if p == "auto":
        return "anthropic" if getattr(config, "ANTHROPIC_API_KEY", "") else "openai"
    return p


def key(config):
    return config.ANTHROPIC_API_KEY if provider(config) == "anthropic" else config.OPENAI_API_KEY


def anthropic_text(prompt, key, model, instructions, timeout=30, max_tokens=4000):
    """One reply from Claude: `instructions` as the system prompt, `prompt` as the message."""
    payload = {"model": model, "max_tokens": max_tokens, "system": instructions,
               "messages": [{"role": "user", "content": prompt}]}
    raw = _post(ANTHROPIC_URL, json.dumps(payload).encode("utf-8"),
                {"x-api-key": key, "anthropic-version": ANTHROPIC_VERSION, "content-type": "application/json"},
                timeout=timeout)
    body = json.loads(raw)
    text = "".join(c.get("text", "") for c in body.get("content") or [] if c.get("type") == "text").strip()
    if not text:
        raise TTSError("empty reply")
    return text
