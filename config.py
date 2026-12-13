import os
from pathlib import Path

ROOT = Path(__file__).parent


def load_dotenv(path=ROOT / ".env"):
    """Read KEY=VALUE lines from .env without overriding real environment variables."""
    if not path.exists():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "'\"":
            value = value[1:-1]
        os.environ.setdefault(key.strip(), value)


load_dotenv()


def _path(name, default):
    p = Path(os.environ.get(name) or default)
    return p if p.is_absolute() else ROOT / p


class Config:
    SECRET_KEY = os.environ.get("SECRET_KEY", "dev-dicta")
    # Markdown file holding the expressions tables (see content/sample.md).
    CONTENT_FILE = _path("CONTENT_FILE", "content/sample.md")
    DATABASE = _path("DATABASE", "data/dicta.db")
    AUDIO_DIR = _path("AUDIO_DIR", "data/audio")
    # Optional single password. Leave empty to run without login (local use).
    DICTA_PASSWORD = os.environ.get("DICTA_PASSWORD", "")
    # Azure Speech: pronunciation scoring, and neural voices for the model reading.
    AZURE_SPEECH_KEY = os.environ.get("AZURE_SPEECH_KEY", "")
    AZURE_SPEECH_REGION = os.environ.get("AZURE_SPEECH_REGION", "")
    AZURE_TTS_VOICE = os.environ.get("AZURE_TTS_VOICE", "en-US-AvaMultilingualNeural")
    # OpenAI text-to-speech, used for the model reading when Azure is not set.
    OPENAI_API_KEY = os.environ.get("OPENAI_API_KEY", "")
    OPENAI_TTS_MODEL = os.environ.get("OPENAI_TTS_MODEL", "gpt-4o-mini-tts")
    OPENAI_TTS_VOICE = os.environ.get("OPENAI_TTS_VOICE", "alloy")
    # Single words: the classic model says isolated words cleanly; the newer
    # model can blur a one-word input. Set to the same as OPENAI_TTS_MODEL to disable.
    OPENAI_TTS_WORD_MODEL = os.environ.get("OPENAI_TTS_WORD_MODEL", "tts-1-hd")
    # auto | azure | openai | browser
    TTS_PROVIDER = os.environ.get("TTS_PROVIDER", "auto")
    # A sentence counts as "said smoothly" after this score on N different days.
    MASTERY_SCORE = int(os.environ.get("MASTERY_SCORE", "85"))
    MASTERY_DAYS = int(os.environ.get("MASTERY_DAYS", "2"))
    REVIEW_AFTER_DAYS = int(os.environ.get("REVIEW_AFTER_DAYS", "14"))
    TIMEZONE = os.environ.get("TZ_NAME", "America/Vancouver")
