# Dicta

Practise saying interview English until it comes out on the first try.

Dicta turns a Markdown table of expressions into a speaking drill: listen to a
model reading of each example sentence, record yourself, get a pronunciation
score with the words to fix marked on the sentence, and watch how many
sentences you can now say smoothly.

## Features

- **Expression bank from Markdown**: reads your own notes (see `content/sample.md` for the format) and picks up edits when the file changes
- **Model reading**: the browser reads each sentence; click any word to hear it alone, toggle slow speed
- **Record and replay**: compare your recording with the model reading
- **Pronunciation scoring**:
  - with Azure Speech configured: overall, accuracy, fluency, completeness and prosody scores, with mispronounced or skipped words marked
  - without it: a rough score from the browser's speech recognition (Chrome or Safari), which only checks whether each word was understood
- **Progress**: "said smoothly" count per section, recurring problem words, review queue
- **Scopes**: top 25, high priority, not yet smooth, due for review, by section, or every sentence containing a problem word
- **Keyboard**: Space listen, R record/stop, P replay mine, S slow, ← → move

A sentence counts as **said smoothly** once it scores 85 or more on two
different days. Silent recordings are not scored.

## Quick start

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python app.py
```

In a new terminal, run `source .venv/bin/activate` again before `python app.py`.

Open http://127.0.0.1:9091 and allow the microphone. It starts with the
bundled sample; point it at your own note:

```bash
CONTENT_FILE="/path/to/ML-System-Design-English-Expressions.md" python app.py
```

## Configuration

| Variable | Default | Description |
|---|---|---|
| `CONTENT_FILE` | `content/sample.md` | Markdown file holding the expression tables |
| `DATABASE` | `data/dicta.db` | SQLite file for practice records |
| `DICTA_PASSWORD` | empty | Single password; empty means no login |
| `SECRET_KEY` | `dev-dicta` | Session signing key; set it when a password is used |
| `AZURE_SPEECH_KEY` / `AZURE_SPEECH_REGION` | empty | Azure Speech resource for pronunciation scoring |
| `MASTERY_SCORE` / `MASTERY_DAYS` | `85` / `2` | Threshold for "said smoothly" |
| `REVIEW_AFTER_DAYS` | `14` | A smooth sentence comes back for review after this many days |

The Azure key stays on the server: the browser only receives a short-lived
token from `/api/speech-token`.

## Docker

```bash
cp .env.example .env   # fill in the values
docker compose up -d --build
```

The container listens on `127.0.0.1:9091`; put your reverse proxy in front
of it. Practice records live in `./data`.

## Tests

```bash
source .venv/bin/activate
pip install pytest
pytest
```

## Docs

- [Product requirements](docs/PRD.md)
- [Technical design](docs/DESIGN.md)

## Tech stack

Flask, SQLite, vanilla HTML/CSS/JS, Web Speech API, Azure Speech SDK.
