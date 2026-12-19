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
    # Interaction expressions (a unit of their own, see docs/UNITS.md); skipped if missing.
    # Kept outside content/, which deployments often replace with their own folder.
    INTERACTION_FILE = _path("INTERACTION_FILE", "builtin/interaction.md")
    # Level 3 cards (docs/UNITS.md, section 17): cards.md and slides/ from the private content
    # folder; level 3 is off when the folder is missing.
    CARDS_DIR = _path("CARDS_DIR", "content/cards")
    # Level 4 questions (docs/UNITS.md, section 18): behavioural ones in the repository,
    # system design ones in the private content folder (skipped when missing).
    BEHAVIOURAL_FILE = _path("BEHAVIOURAL_FILE", "builtin/behavioural.md")
    QUICK_FILE = _path("QUICK_FILE", "builtin/quick.md")
    QUESTIONS_FILE = _path("QUESTIONS_FILE", "content/questions.md")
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
    # Single words: tts-1-hd reads a lone word clearly; gpt-4o-mini-tts gave
    # silent or near-silent clips for some words. tts-1-hd is announced to shut
    # down on 2027-01-06; after that the words fall back to OPENAI_TTS_MODEL.
    OPENAI_TTS_WORD_MODEL = os.environ.get("OPENAI_TTS_WORD_MODEL", "tts-1-hd")
    # Speech to text for scoring: auto | openai | azure | browser. "auto" uses OpenAI when
    # OPENAI_API_KEY is set, else Azure when AZURE_SPEECH_KEY is set; "browser" keeps the
    # browser's own recogniser only.
    STT_PROVIDER = os.environ.get("STT_PROVIDER", "auto").lower()
    OPENAI_STT_MODEL = os.environ.get("OPENAI_STT_MODEL", "gpt-transcribe")
    # Chinese translation of each example sentence (made once, then kept in the database).
    OPENAI_TEXT_MODEL = os.environ.get("OPENAI_TEXT_MODEL", "gpt-6-luna")
    # Judges a recall try: meaning, corrections (docs/UNITS.md). It is waited for after every
    # answer, so a fast model on the fastest service tier; if the key cannot use them, the
    # text model on the standard tier is used instead (see judge.Judge).
    OPENAI_JUDGE_MODEL = os.environ.get("OPENAI_JUDGE_MODEL", "gpt-6-astra")
    OPENAI_JUDGE_TIER = os.environ.get("OPENAI_JUDGE_TIER", "ultrafast")
    # Who judges answers and translates: auto | openai | anthropic. "auto" uses Claude when
    # ANTHROPIC_API_KEY is set, else OpenAI.
    JUDGE_PROVIDER = os.environ.get("JUDGE_PROVIDER", "auto").lower()
    ANTHROPIC_API_KEY = os.environ.get("ANTHROPIC_API_KEY", "")
    # quick replies (recall, Part 1, repair, translation) and long ones (Part 2 answers, cards)
    ANTHROPIC_FAST_MODEL = os.environ.get("ANTHROPIC_FAST_MODEL", "claude-haiku-5-5")
    ANTHROPIC_TEXT_MODEL = os.environ.get("ANTHROPIC_TEXT_MODEL", "claude-sonnet-5-5")
    # auto | azure | openai | browser
    TTS_PROVIDER = os.environ.get("TTS_PROVIDER", "auto")
    # A recording at or above this score passes. Passing on one day = stage 1
    # (read once); passing on a second, different day = stage 2 (said smoothly).
    PASS_SCORE = int(os.environ.get("PASS_SCORE") or os.environ.get("MASTERY_SCORE") or "80")
    # Today's practice: at most this many new sentences a day, this many in one round.
    NEW_PER_DAY = int(os.environ.get("NEW_PER_DAY", "8"))
    # Sentences in one round (about 5 minutes); the page can change it.
    SESSION_SIZE = int(os.environ.get("SESSION_SIZE", "10"))
    # First and latest recording of each sentence, for the before/after replay.
    RECORDINGS_DIR = _path("RECORDINGS_DIR", "data/recordings")
    TIMEZONE = os.environ.get("TZ_NAME", "America/Vancouver")
    # Time in use: a gap of more than this many seconds between two signs of
    # use (input, a reading playing, a recording) counts as away.
    USAGE_IDLE_SECONDS = int(os.environ.get("USAGE_IDLE_SECONDS") or "60")
