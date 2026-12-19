# Dicta

> **Current implementation note:** this README describes the app as it exists today, including its transitional home-page shortcuts. The agreed target navigation and development priorities are documented in [Product Architecture](docs/PRODUCT-ARCHITECTURE.md); detailed learning mechanics are in [UNITS](docs/UNITS.md).

Practise answering interview questions out loud in English, a little every day.

Dicta plays an interview question, records your answer, and shows what to fix on
your own words. You fix the marked sentences, answer again, and the question comes
back a few days later to see whether the fix stuck.

## Daily practice

Three ways in on the home page: quick questions (about 4 minutes), one full answer (about 8 minutes), or both (about 12–15 minutes; Enter). See docs/UNITS.md, part 6:

1. **Quick questions**: four short questions on one topic, heard and answered in a
   sentence or two each. The time from the end of the question to your first word
   is recorded. The next question plays as soon as an answer ends; judging runs in
   the background, so there is one wait, after the fourth. Feedback is one line per
   question with the full text folded away, and at most two marks on your English.
   Only the questions with a mark or a miss are answered again (S skips that).
2. **One full answer**: one question, answered in one to two minutes. A
   behavioural question, a system design question, or a slide card from your own
   deck (the slide is shown and you walk through the marked part). The feedback is
   the content in one sentence, your whole answer with every change marked, and at
   most two marks to work on.
3. **Repair**: each marked sentence, in its corrected form, is shadowed (scored by
   Azure when it is set up) and then said from its Chinese meaning (judged on
   meaning, when OpenAI is set up).
4. **Answer again**: the same question, only the two marks are checked.

Questions come in a fixed order with nothing to choose: retests that are due, then
questions not yet fixed, then new ones (the three kinds take turns). A question is
retested 3 days later and again 2 weeks after that; answered well both times, it is
learned. S switches to another question or quick-question topic before you start
speaking; Esc leaves. The summary offers one more of the same, or the other kind.

## Pages

- **Practice**: browse the personal question bank by Topic (Behavioural, Recommendation Systems, ML System Design, ML/AI Fundamentals, Project Deep Dive) and Practice Type (Part 1 Quick Questions or Part 2 Full Answer).
- **今天**: the current quick-start shortcuts, each saying what it holds next, and how many questions are learned.
- **进度**: quick-question topics and full-answer questions learned / practised / due
  for a retest / in all, by kind; the last few retests and how many of the earlier
  marks were right; the baseline test (three fixed questions, about every 4 weeks);
  minutes practised a day.
- **句子库**: the sentence practice Dicta started with, opened when you want it:
  shadowing rounds of 10 sentences (model reading, record, pronunciation score with
  the sounds to fix), recall (say a sentence from its Chinese), interaction
  expressions, problem words, the sentence map and its charts.
- **Listen & Repeat** (Tools): hear one sentence from the sentence library without seeing it, as often as you like, say it back, then see the sentence, its Chinese, what was recognised and a word-by-word comparison; retry if you want (kept apart from the first try). Uses the configured speech-to-text and, with Azure, a separate pronunciation score. See docs/LISTEN-AND-REPEAT.md.
- **⋯ → 自检**: tests each step from the model voice to scoring when something seems off.

Keyboard in an answer: Enter start / finish / next, Space hear the question again,
T show its text, H a hint (that answer counts as practice), S another question, Esc leave.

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
| `CARDS_DIR` | `content/cards` | Slide cards: `cards.md` and `slides/NN.png`; no cards are offered when the folder is missing |
| `DATABASE` | `data/dicta.db` | SQLite file for practice records |
| `DICTA_PASSWORD` | empty | Single password; empty means no login |
| `SECRET_KEY` | `dev-dicta` | Session signing key; set it when a password is used |
| `AZURE_SPEECH_KEY` / `AZURE_SPEECH_REGION` | empty | Azure Speech resource: pronunciation scoring and neural voices |
| `AZURE_TTS_VOICE` | `en-US-AvaMultilingualNeural` | Azure voice for the model reading |
| `OPENAI_API_KEY` | empty | OpenAI text-to-speech (used when Azure is not set) and sentence translation |
| `OPENAI_TTS_MODEL` / `OPENAI_TTS_VOICE` | `gpt-4o-mini-tts` / `alloy` | OpenAI model and voice |
| `OPENAI_TTS_WORD_MODEL` | `tts-1-hd` | Model for single words, which it reads clearly on their own. Announced to shut down 2027-01-06; words then fall back to `OPENAI_TTS_MODEL` |
| `STT_PROVIDER` | `auto` | Speech to text: `openai`, `azure` (uses the Azure Speech key), or `browser`; `auto` = OpenAI when its key is set, else Azure |
| `JUDGE_PROVIDER` | `auto` | Who judges answers and translates: `anthropic` (Claude) or `openai`; `auto` = Claude when `ANTHROPIC_API_KEY` is set |
| `ANTHROPIC_API_KEY` | empty | Claude API key, for judging and translation |
| `ANTHROPIC_FAST_MODEL` / `ANTHROPIC_TEXT_MODEL` | `claude-haiku-5-5` / `claude-sonnet-5-5` | Quick judgments and translation / Part 2 answers and cards |
| `OPENAI_STT_MODEL` | `gpt-transcribe` | Speech-to-text model used for scoring |
| `OPENAI_TEXT_MODEL` | `gpt-6-luna` | Translates each example sentence into Chinese, once (Responses API) |
| `OPENAI_JUDGE_MODEL` | `gpt-6-astra` | Judges a recall answer: meaning score, corrected version, tips (docs/UNITS.md) |
| `OPENAI_JUDGE_TIER` | `ultrafast` | Service tier for the judge; if the key cannot use the model or tier, `OPENAI_TEXT_MODEL` on the standard tier is used |
| `TTS_PROVIDER` | `auto` | `auto`, `azure`, `openai` or `browser` |
| `AUDIO_DIR` | `data/audio` | Cache of generated readings |
| `PASS_SCORE` | `80` | A recording at or above this passes (`MASTERY_SCORE` still works) |
| `NEW_PER_DAY` | `8` | New sentences in a shadowing round of the sentence library |
| `SESSION_SIZE` | `10` | Sentences in one shadowing round of the sentence library |
| `RECORDINGS_DIR` | `data/recordings` | First and latest recording of each sentence |

Keys stay on the server: the browser only receives a short-lived Azure
token from `/api/speech-token` and finished mp3 files from `/api/tts`, which
only reads text that appears in the expression bank.

If one clip sounds wrong, regenerate it:

```bash
python tts.py forward --fresh
```

## Slide cards

Slide cards are Part 2 questions. Put them in a `cards/` folder inside your content folder:

```
cards/
  cards.md        one "## <id> <title>" heading per card, with 幻灯片, 讲哪部分 and three 要点
  slides/03.png   one image per slide
```

With Docker, that is `$CONTENT_DIR/cards/`, which the container already sees as
`/app/content/cards`. Practice records are kept by card id (as `card-<id>`), so
editing the key points keeps them. A card with a missing image or without exactly three points is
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
- [Question bank taxonomy and content format](docs/QUESTION-BANK.md)
- [Earlier documents (history)](docs/archive/README.md)

## Tech stack

Flask, SQLite, vanilla HTML/CSS/JS, Web Speech API, Azure Speech SDK.
