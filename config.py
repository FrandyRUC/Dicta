import os
from pathlib import Path

ROOT = Path(__file__).parent


class Config:
    SECRET_KEY = os.environ.get("SECRET_KEY", "dev-dicta")
    # Markdown file holding the expressions tables (see content/sample.md).
    CONTENT_FILE = Path(os.environ.get("CONTENT_FILE", ROOT / "content" / "sample.md"))
    DATABASE = Path(os.environ.get("DATABASE", ROOT / "data" / "dicta.db"))
    # Optional single password. Leave empty to run without login (local use).
    DICTA_PASSWORD = os.environ.get("DICTA_PASSWORD", "")
    # Azure Speech: when both are set, pronunciation is scored by Azure;
    # otherwise the browser's speech recognition gives a rough score.
    AZURE_SPEECH_KEY = os.environ.get("AZURE_SPEECH_KEY", "")
    AZURE_SPEECH_REGION = os.environ.get("AZURE_SPEECH_REGION", "")
    # A sentence counts as "said smoothly" after this score on N different days.
    MASTERY_SCORE = int(os.environ.get("MASTERY_SCORE", "85"))
    MASTERY_DAYS = int(os.environ.get("MASTERY_DAYS", "2"))
    REVIEW_AFTER_DAYS = int(os.environ.get("REVIEW_AFTER_DAYS", "14"))
    TIMEZONE = os.environ.get("TZ_NAME", "America/Vancouver")
