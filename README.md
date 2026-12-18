# Dicta

Practise saying interview English until it comes out on the first try.

Dicta turns a Markdown table of expressions into a speaking drill: listen to a
model reading of each example sentence, record yourself, get a pronunciation
score with the words to fix marked on the sentence, and watch how many
sentences you can now say smoothly.

## Features

- **One short round a day**: "开始今天的练习" gives a round of about 10 sentences (5 minutes): about half new sentences (top 25 first, then high priority, then the rest; never back to the start), the rest due reviews, alternating. One round completes the day; the summary offers the next round straight away. Round size and new sentences per day are set on the home page
- **A minute on problem words after each round**: the top 4 problem words follow automatically, then one summary covers both
- **Sentences that keep failing rest**: missed on more days, they come back after 1, 2, 4, then 7 days instead of daily, and are listed on the progress page as stuck
- **30-day trend**: sentences said smoothly so far, and the daily average score
- **Hands-free loop**: the model reading plays, recording starts by itself, stops by itself once you have finished (a short pause once the end of the sentence is heard; a longer one if you stop part-way, which is usually thinking), is scored, and a pass moves on; a miss gets one more listen-and-try, then comes back a few sentences later
- **Stages instead of statuses**: ☆ new → ★ read once (passed one day) → ★★ said smoothly (passed again on a later day). Every card says what the next step is. Reviews come back after 1, 3, 7, 14, then 30 days
- **Sentence translation, folded away**: press T to see the Chinese of the example sentence (made by OpenAI the first time, then kept), with the expression's meaning and notes underneath
- **Light the map**: every sentence is a tile that turns from grey to gold as it moves up the stages
- **Small rewards**: sound and animation on a pass, a first-try combo counter, a bigger celebration on each stage up, a daily streak (one missed day in seven is forgiven), achievements, and a summary that replays your first and latest recording of the sentence you improved most
- **Expression bank from Markdown**: reads your own notes (see `content/sample.md` for the format) and picks up edits when the file changes
- **Natural model reading**: Azure or OpenAI neural voices, generated once per sentence and cached; click a word, or rest the pointer on it, to hear it alone; toggle slow speed. Without either key it falls back to the browser's voice
- **Scoring**: with Azure Speech (see below), Azure pronunciation assessment against the sentence: overall score, accuracy per sound (the sounds to watch are marked in the correct IPA), fluency (pace and where you paused), completeness, and intonation/rhythm (unexpected or missing pauses, flat intonation). Without Azure, an OpenAI or browser transcript decides which words were said; words heard as a similar-sounding word count as near misses, judged by dictionary phones, passing at 80
- **Talk about a slide (level 3)**: after the recall cards, two cards from your own slide deck. The slide and the part to talk about are shown, recording starts by itself, and you talk for about 30 seconds in English. The AI judge says which of the card's three key points came across and gives at most two suggestions, in a content column and a language column. Not passed: once more with the points in view (practice). Stuck: H, or 10 seconds of silence, shows the points. Cards live in your content folder (see below), not in this repository
- **Free practice**: any section from the progress page or the map; finishing a section offers the next one
- **Problem-word drill**: words marked wrong in sentences are listed on the progress page; click one to drill words on their own (hear it, see its IPA, say it, two correct in a row clears it). Clicking any word in a sentence also shows its IPA. IPA comes from the CMU Pronouncing Dictionary (bundled in `vendor/cmudict`); words it lacks, like model names, are asked of the OpenAI model once. Cleared words leave the list until they go wrong in a sentence again. Small function words are left out, since missing them is usually the recogniser, not you
- **Keyboard**: Enter start / carry on, Space play/pause, R record/stop (or hold R, or the record button, while speaking and let go to score at once), P replay mine, T Chinese, E read the expression, S slow, A automatic mode on/off, ← → move, Esc stop

> This list still describes the sentence practice that came first. Daily practice is being simplified to answering interview questions (quick questions, then one full answer); sentence practice moves to its own library page. See `docs/UNITS.md` part 6 and `docs/NEXT.md`; this section is rewritten with that change.

## Azure pronunciation assessment (recommended for scoring)

With an Azure Speech resource, every recording is scored by Azure's pronunciation assessment against the sentence: accuracy down to each sound, fluency, completeness, and prosody (intonation and rhythm). Without it, scoring falls back to speech-to-text (OpenAI, or the browser), which can only tell whether each word was said.

1. In the Azure portal, create a **Speech** resource (under Azure AI services). Pick a region close to you, e.g. `westus2`.
2. Open the resource's **Keys and Endpoint** page and copy **Key 1** and the **Location/Region**.
3. Set them in `.env`, and keep the OpenAI voice for the model readings:
   ```
   AZURE_SPEECH_KEY=<key 1>
   AZURE_SPEECH_REGION=westus2
   TTS_PROVIDER=openai
   ```
4. Restart. The header shows **Azure 发音评估**. The key stays on the server; the page gets a short-lived token from `/api/speech-token`.

Prosody assessment is only available for en-US, which is what Dicta uses.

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
| `CARDS_DIR` | `content/cards` | Level 3 cards: `cards.md` and `slides/NN.png`; level 3 is off when the folder is missing |
| `DATABASE` | `data/dicta.db` | SQLite file for practice records |
| `DICTA_PASSWORD` | empty | Single password; empty means no login |
| `SECRET_KEY` | `dev-dicta` | Session signing key; set it when a password is used |
| `AZURE_SPEECH_KEY` / `AZURE_SPEECH_REGION` | empty | Azure Speech resource: pronunciation scoring and neural voices |
| `AZURE_TTS_VOICE` | `en-US-AvaMultilingualNeural` | Azure voice for the model reading |
| `OPENAI_API_KEY` | empty | OpenAI text-to-speech (used when Azure is not set) and sentence translation |
| `OPENAI_TTS_MODEL` / `OPENAI_TTS_VOICE` | `gpt-4o-mini-tts` / `alloy` | OpenAI model and voice |
| `OPENAI_TTS_WORD_MODEL` | `tts-1-hd` | Model for single words, which it reads clearly on their own. Announced to shut down 2027-01-06; words then fall back to `OPENAI_TTS_MODEL` |
| `STT_PROVIDER` | `auto` | `auto` scores from OpenAI speech-to-text when `OPENAI_API_KEY` is set; `browser` keeps the browser's recogniser only |
| `OPENAI_STT_MODEL` | `gpt-transcribe` | Speech-to-text model used for scoring |
| `OPENAI_TEXT_MODEL` | `gpt-6-luna` | Translates each example sentence into Chinese, once (Responses API) |
| `OPENAI_JUDGE_MODEL` | `gpt-6-astra` | Judges a recall answer: meaning score, corrected version, tips (docs/UNITS.md) |
| `OPENAI_JUDGE_TIER` | `ultrafast` | Service tier for the judge; if the key cannot use the model or tier, `OPENAI_TEXT_MODEL` on the standard tier is used |
| `TTS_PROVIDER` | `auto` | `auto`, `azure`, `openai` or `browser` |
| `AUDIO_DIR` | `data/audio` | Cache of generated readings |
| `PASS_SCORE` | `80` | A recording at or above this passes (`MASTERY_SCORE` still works) |
| `NEW_PER_DAY` | `8` | New sentences in today's round |
| `SESSION_SIZE` | `10` | Sentences in one round (about 5 minutes); the home page can change it |
| `RECORDINGS_DIR` | `data/recordings` | First and latest recording of each sentence |

Keys stay on the server: the browser only receives a short-lived Azure
token from `/api/speech-token` and finished mp3 files from `/api/tts`, which
only reads text that appears in the expression bank.

If one clip sounds wrong, regenerate it:

```bash
python tts.py forward --fresh
```

## Level 3 cards

Put the cards in a `cards/` folder inside your content folder:

```
cards/
  cards.md        one "## <id> <title>" heading per card, with 幻灯片, 讲哪部分 and three 要点
  slides/03.png   one image per slide
```

With Docker, that is `$CONTENT_DIR/cards/`, which the container already sees as
`/app/content/cards`. Practice records are kept by card id, so editing the key
points keeps them. A card with a missing image or without exactly three points is
skipped; the server log says which.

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

- [Where things stand and what comes next](docs/NEXT.md)
- [Product vision, one page](docs/VISION.md)
- [Spec: practice rules and design notes](docs/UNITS.md)
- [Earlier documents (history)](docs/archive/README.md)

## Tech stack

Flask, SQLite, vanilla HTML/CSS/JS, Web Speech API, Azure Speech SDK.
