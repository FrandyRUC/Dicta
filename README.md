# Dicta

Practise saying interview English until it comes out on the first try.

Dicta turns a Markdown table of expressions into a speaking drill: listen to a
model reading of each example sentence, record yourself, get a pronunciation
score with the words to fix marked on the sentence, and watch how many
sentences you can now say smoothly.

## Features

- **One button a day**: "开始今天的练习" builds today's round: up to 8 new sentences (top 25 first, then high priority, then the rest; never back to the start) alternating with up to 10 due reviews, then ones not yet passed. Both numbers can be changed on the home page. A round ends on a summary page instead of looping
- **Hands-free loop**: the model reading plays, recording starts by itself, stops after a one-second pause, is scored, and a pass moves on; a miss gets one more listen-and-try, then comes back a few sentences later
- **Stages instead of statuses**: ☆ new → ★ read once (passed one day) → ★★ said smoothly (passed again on a later day). Every card says what the next step is. Reviews come back after 1, 3, 7, 14, then 30 days
- **Sentence translation, folded away**: press T to see the Chinese of the example sentence (made by OpenAI the first time, then kept), with the expression's meaning and notes underneath
- **Light the map**: every sentence is a tile that turns from grey to gold as it moves up the stages
- **Small rewards**: sound and animation on a pass, a first-try combo counter, a bigger celebration on each stage up, a daily streak (one missed day in seven is forgiven), achievements, and a summary that replays your first and latest recording of the sentence you improved most
- **Expression bank from Markdown**: reads your own notes (see `content/sample.md` for the format) and picks up edits when the file changes
- **Natural model reading**: Azure or OpenAI neural voices, generated once per sentence and cached; click a word, or rest the pointer on it, to hear it alone; toggle slow speed. Without either key it falls back to the browser's voice
- **Pronunciation scoring**: with Azure Speech, overall, accuracy, fluency, completeness and prosody scores; without it, a rough score from the browser's speech recognition (Chrome or Safari) that only checks whether each word was understood
- **Free practice**: any section from the progress page or the map; finishing a section offers the next one
- **Problem-word drill**: words marked wrong in sentences are listed on the progress page; click one to drill words on their own (hear it, see its IPA, say it, two correct in a row clears it). Clicking any word in a sentence also shows its IPA. IPA comes from the CMU Pronouncing Dictionary (bundled in `vendor/cmudict`); words it lacks, like model names, are asked of the OpenAI model once. Cleared words leave the list until they go wrong in a sentence again. Small function words are left out, since missing them is usually the recogniser, not you
- **Keyboard**: Enter start / carry on, Space play/pause, R record/stop, P replay mine, T Chinese, E read the expression, S slow, A automatic mode on/off, ← → move, Esc stop

See `docs/PRD.md` for the plan: v0.3 adds intonation and rhythm scoring with pitch and waveform comparison, v0.4 adds recall mode and AI interview questions.

## Quick start

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
python app.py
```

In a new terminal, run `source .venv/bin/activate` again before `python app.py`.

Open http://127.0.0.1:9091 and allow the microphone. It starts with the
bundled sample. Settings go in a `.env` file next to `app.py` (copy
`.env.example`), for example:

```bash
CONTENT_FILE=content/ML-System-Design-English-Expressions.md
AZURE_SPEECH_KEY=...
AZURE_SPEECH_REGION=westus2
```

## Configuration

| Variable | Default | Description |
|---|---|---|
| `CONTENT_FILE` | `content/sample.md` | Markdown file holding the expression tables |
| `DATABASE` | `data/dicta.db` | SQLite file for practice records |
| `DICTA_PASSWORD` | empty | Single password; empty means no login |
| `SECRET_KEY` | `dev-dicta` | Session signing key; set it when a password is used |
| `AZURE_SPEECH_KEY` / `AZURE_SPEECH_REGION` | empty | Azure Speech resource: pronunciation scoring and neural voices |
| `AZURE_TTS_VOICE` | `en-US-AvaMultilingualNeural` | Azure voice for the model reading |
| `OPENAI_API_KEY` | empty | OpenAI text-to-speech (used when Azure is not set) and sentence translation |
| `OPENAI_TTS_MODEL` / `OPENAI_TTS_VOICE` | `gpt-4o-mini-tts` / `alloy` | OpenAI model and voice |
| `OPENAI_TTS_WORD_MODEL` | `tts-1-hd` | Model for single words, which it says more cleanly in isolation |
| `OPENAI_TEXT_MODEL` | `gpt-6-luna` | Translates each example sentence into Chinese, once (Responses API) |
| `TTS_PROVIDER` | `auto` | `auto`, `azure`, `openai` or `browser` |
| `AUDIO_DIR` | `data/audio` | Cache of generated readings |
| `PASS_SCORE` | `85` | A recording at or above this passes (`MASTERY_SCORE` still works) |
| `NEW_PER_DAY` | `8` | New sentences in today's round |
| `SESSION_SIZE` | `25` | Most sentences in one round |
| `REVIEWS_PER_ROUND` | `10` | Most reviews in one round; the rest wait (the home page can change this and new sentences per day) |
| `RECORDINGS_DIR` | `data/recordings` | First and latest recording of each sentence |

Keys stay on the server: the browser only receives a short-lived Azure
token from `/api/speech-token` and finished mp3 files from `/api/tts`, which
only reads text that appears in the expression bank.

If one clip sounds wrong, regenerate it:

```bash
python tts.py forward --fresh
```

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
