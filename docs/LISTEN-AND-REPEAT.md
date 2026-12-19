# Listen & Repeat — Product Design

**Status:** Approved product design; MVP implemented 2026-12-18 (see section 13)  
**Version:** 1.0  
**Scope:** A sentence-by-sentence, audio-first listening and spoken-reproduction exercise inside Dicta.

## 1. Product definition

Listen & Repeat trains the learner to hear an English sentence and reproduce the original sentence as accurately as possible from memory.

The learner hears one sentence without seeing its text, then records themselves repeating what they heard. After submission, Dicta compares the spoken response with the reference sentence and gives separate feedback on:

- **Listening / reproduction accuracy:** which words were correctly heard and reproduced, omitted, substituted, or added.
- **Pronunciation:** how clearly the learner produced the words they attempted.
- **Uncertainty:** where speech recognition or alignment is not reliable enough to make a confident judgment.

This is not a summarisation or free-speaking exercise. The task is to reproduce the sentence, not explain its meaning in different words.

## 2. Product principles

1. **Audio first; text stays hidden.** Do not show the reference sentence, translation, subtitles, vocabulary hints, or transcript before the first submission.
2. **One sentence at a time.** Each exercise has a clear listen → repeat → evaluate loop.
3. **Unlimited replay.** The learner may replay the sentence as often as needed. Record replay count and timing; do not penalise replay count.
4. **Separate listening from pronunciation.** A recognition error is not automatically a listening failure. ASR may mis-transcribe an accent, connected speech, or an otherwise intelligible response.
5. **First-attempt performance matters.** Preserve the result before coaching or repeated practice, so later improvement does not overwrite the baseline.
6. **Feedback should be small and actionable.** Prioritise one or two important issues rather than overwhelming the learner with a long error list.

## 3. Core interaction

### Step 1 — Listen

- Show the exercise/session title and sentence position (for example, “Sentence 3 of 8”).
- Play the audio.
- Provide a replay control and visible replay count.
- Allow unlimited replay.
- Keep all text-based clues hidden.
- Record replay count, first-play time, last-play time, and time from first play to recording start.

### Step 2 — Repeat

(Revised 2026-12-18 after first use: fewer key presses; no separate submit step.)

- Recording starts by itself when the sentence finishes playing. It waits for the first word, so there is no time pressure.
- Before the first word, replay is still available: the waiting recording is dropped and not counted, and it starts again when the sentence ends.
- A pause after speaking ends the recording. Before about 70 % of the sentence's length a pause is usually recalling the rest, so it waits longer. Enter (or the button) ends it at once.
- An ended recording is sent straight away. There is no separate submit step and no listening to it before sending; the learner's recording can be replayed next to the feedback.
- Esc while recording drops that recording and starts a fresh one.
- Do not reveal the reference text before submission.

### Step 3 — Evaluate

Use speech recognition and pronunciation assessment as complementary signals:

1. Transcribe the learner's recording.
2. Align the transcript against the reference sentence at word level.
3. Identify likely correct words, substitutions, omissions, insertions, and uncertain regions.
4. Run pronunciation assessment on the audio where supported.
5. Combine the evidence to diagnose likely causes, without treating ASR output as ground truth.

Potential diagnoses include:
- unfamiliar vocabulary or a word not recognised in connected speech;
- weak forms, linking, reductions, or stress patterns that made a phrase hard to hear;
- a sound contrast that was heard or produced incorrectly;
- a word the learner heard correctly but could not pronounce clearly;
- ASR uncertainty or transcription failure.

If ASR confidence is low or the transcript conflicts with pronunciation evidence, mark the region as uncertain and avoid a definitive listening-error judgment.

### Step 4 — Reveal and coach

Only after the first submission, reveal:

- the original sentence;
- a Chinese translation;
- the learner's transcript;
- a word-level comparison;
- pronunciation feedback for the most important sound or word;
- a short explanation of the likely listening difficulty, when evidence supports one.

Suggested visual states:
- **Correct:** reproduced word matches the reference.
- **Substitution:** a different word was recognised.
- **Omission:** a reference word appears to be missing.
- **Insertion:** an extra word appears in the response.
- **Uncertain:** ASR/alignment evidence is insufficient.

Keep the feedback focused on one or two high-value corrections. Do not imply that every mismatch is necessarily a listening failure.

### Step 5 — Practise again

After the reveal, the learner can:
- replay the original audio;
- replay their own recording;
- replay a difficult segment, if segment audio is available;
- record another attempt.

Keep all attempts. Clearly distinguish the first submitted attempt from coached retries.

## 4. Metrics and scoring

Do not collapse everything into one opaque score in the first version.

| Metric | Meaning | Role |
|---|---|---|
| First-attempt word accuracy | Correctly reproduced reference words divided by reference words | Primary listening/reproduction metric |
| Word coverage | Reference words attempted or matched, including substitutions where appropriate | Diagnostic |
| Omission rate | Reference words not reproduced | Diagnostic |
| Substitution rate | Replaced reference words | Diagnostic |
| Insertion rate | Extra words in the response | Diagnostic |
| Pronunciation assessment | Clarity/accuracy of attempted speech, using supported pronunciation signals | Separate pronunciation metric |
| Replay count | Number of times the original audio was replayed before submission | Context, not a penalty |
| Retry improvement | Change between first attempt and later attempts | Learning progress |

Keep the first-attempt result immutable. Store retries separately.

### Important distinction: first listen vs first submitted attempt

These are different measurements and should not be conflated:

- **First-listen accuracy:** performance after exactly one play, before any replay. This is the cleanest measure of immediate listening.
- **First-submission accuracy:** performance on the first recording submitted, after however many replays the learner chose.

Because replay is unlimited, first-submission accuracy alone does not tell us how much was understood on the first listen. For the MVP, record replay count and report first-submission accuracy; consider an optional one-play diagnostic later if it can be introduced without undermining the main practice experience.

## 5. Difficulty and content

Suggested sentence/audio duration levels:

| Level | Audio duration | Focus |
|---|---:|---|
| 1 | 2–5 seconds | Clear, common phrases |
| 2 | 5–10 seconds | Everyday connected speech |
| 3 | 10–20 seconds | Longer clauses and natural phrasing |
| 4 | 20–30 seconds | Dense technical or conversational sentences |
| 5 | 30–60 seconds | Extended utterances |

Start the MVP with Levels 1–3.

Initial content themes:
- Technical Meetings
- ML & Recommendation Systems
- ML System Design
- Job Interviews
- Everyday Canadian English

Prefer natural North American English at realistic speaking speed. Include varied but intelligible speakers where practical.

Each content item should include:
- stable sentence ID;
- topic and difficulty;
- reference text;
- audio asset or TTS configuration;
- speaker/accent metadata where known;
- Chinese translation;
- optional post-submission vocabulary or connected-speech notes;
- ordering/group/session metadata.

## 6. Session design

- A short session should take approximately 5–8 minutes.
- A typical session contains 5–10 sentences.
- Each sentence follows the same listen → repeat → evaluate → reveal loop.
- Do not interrupt the learner with explanations before the attempt.
- End with a concise summary of listening accuracy, pronunciation observations, and one recommended focus.

## 7. Progress

Track progress over time using trustworthy, attempt-level data:

- first-submission word accuracy;
- replay counts and their trend;
- recurring omitted or substituted words;
- recurring difficult sound patterns;
- pronunciation trend;
- improvement from first attempt to retry;
- performance by topic and difficulty.

The long-term signal of improvement is not merely a higher score after many replays. It is being able to reproduce natural-speed sentences accurately with fewer replays and less effort.

## 8. Relationship to other Dicta exercises

Keep the exercise types distinct:

| Exercise | Learner's task | Primary skill |
|---|---|---|
| Listen & Repeat | Hear one sentence and reproduce the same sentence | Listening precision and spoken reproduction |
| Shadowing | Speak along with or immediately after model audio, focusing on sound, rhythm, and intonation | Pronunciation, rhythm, fluency |
| Listen & Retell | Listen to a passage and explain its meaning in the learner's own words | Listening comprehension and spontaneous speaking |
| Interview Practice | Hear a question and formulate an answer | Interview communication |
| Mock Interview | Sustain a multi-turn interview, including follow-up questions | Integrated interview performance |

Listen & Repeat should be a distinct practice type. It should complement, not replace, existing interview practice, sentence resources, shadowing, or recall.

## 9. Technical direction

Inspect the current implementation before coding. Reuse existing speech infrastructure where it genuinely fits; do not create parallel services without a demonstrated need.

Potential existing components to evaluate include:
- `stt.py` for speech-to-text;
- `pronounce.py` / existing pronunciation assessment integration;
- `tts.py` for text-to-speech or audio generation;
- `judge.py` for language-model feedback, if appropriate;
- `db.py` for persistence;
- existing recording and audio playback code in `static/` and `templates/`.

Potential additions (subject to code inspection):
- a dedicated Listen & Repeat frontend module;
- a backend service/API for sentence delivery and attempt evaluation;
- persistence for sentence metadata and listening attempts.

Suggested logical data entities:

**ListeningSentence**
- `id`, `topic`, `difficulty`, `reference_text`, `translation`, `audio_url`, `speaker`, `created_at`

**ListeningAttempt**
- `id`, `user_id`, `sentence_id`, `attempt_number`, `replay_count`, `transcript`, `word_alignment`, `word_accuracy`, `pronunciation_result`, `recording_reference`, `asr_uncertainty`, `created_at`

These are conceptual fields, not a mandate to add tables exactly as written. Follow the repository's existing persistence patterns and migration conventions.

## 10. MVP acceptance criteria

The first implementation is acceptable when:

- [x] A learner can start a Listen & Repeat session.
- [x] Sentences play one at a time.
- [x] Reference text and translation remain hidden before first submission.
- [x] Replay is unlimited and replay count is recorded accurately.
- [x] The learner can record and finish (a pause or Enter), and the recording is submitted at once; it can be replayed beside the feedback.
- [x] The response is transcribed and compared with the reference at word level.
- [x] Pronunciation feedback is reported separately from listening/reproduction accuracy.
- [x] Uncertain ASR/alignment results are not automatically marked as learner errors.
- [x] The original sentence, translation, transcript, and comparison appear after submission.
- [x] The learner can retry, and attempts remain separately stored.
- [x] First attempt and retry results are distinguishable.
- [x] Existing Dicta practice flows continue to work.

## 11. Out of scope for the MVP

- Free-form retelling or passage summarisation.
- Live conversational AI.
- Complex adaptive curriculum.
- Leaderboards, public content marketplace, or heavy gamification.
- A complex single composite score.
- Automatic claims about the cause of every recognition error.

## 12. Product success signals

The feature is useful if, over repeated practice, the learner:
- recognises familiar written vocabulary more quickly from audio;
- reproduces natural connected speech more accurately;
- needs fewer replays for similar material;
- makes fewer recurring omissions and substitutions;
- improves listening precision without confusing it with accent or pronunciation perfection.

## 13. Implementation notes (MVP, 2026-12-18)

What was built, and the decisions the design above left open.

**Where it lives.** Sidebar → Tools → Listen & Repeat. Backend: `listening.py` (sentences, word alignment, merge with pronunciation evidence, focus, session summary), routes `/api/listening/*` in `app.py`, the Azure call `stt.azure_pronunciation`, tables `listening_sessions` and `listening_attempts` in `db.py`. Frontend: `static/listen.js`, the `view-listen` section of `templates/index.html`, styles at the end of `static/style.css`.

**Content.** No new sentences were written. The pool is the sentence library's example sentences (`CONTENT_FILE` plus `builtin/interaction.md`), one entry per distinct sentence. Topic is the library section's title. Difficulty is the estimated audio length at about 2.6 words a second: Level 1 is under 5 s, Level 2 is 5–10 s, Level 3 is 10–20 s. Longer sentences are left out of the MVP. Topics named in section 5 that have no content yet (for example Everyday Canadian English) do not appear. A session holds up to 8 sentences, ordered as new ones first, then the weakest by last first-attempt accuracy, then the least recently practised.

**Text stays hidden.** The session reply carries sentence ids only, and the audio comes from `/api/listening/audio/<id>`. The reply to the first recording is the first to carry the sentence. The one exception is when no natural voice (Azure/OpenAI) is configured: the session then includes the text so the browser's voice can read it. The page shows no sentence text in any case before submission. Note that the page's general item list (`/api/items`, loaded at start-up for the sentence library) still contains the library's sentences in memory, though nothing displays them.

**Evaluation.**
1. The browser converts the recording to a 16 kHz WAV and uploads it. The original format is sent instead when conversion fails or the recording is longer than 30 s.
2. The server transcribes it with the configured recogniser (`Transcriber`). The recogniser is never given the sentence; at most its technical terms go in as spelling hints, as elsewhere in Dicta.
3. In parallel, the server runs Azure pronunciation assessment (short-audio REST API, miscue on) against the sentence, with abbreviations spelled out.
4. The transcript is aligned with the sentence word by word: a similarity-weighted edit distance on the same units as `static/match.js`. Contractions, plurals, hyphen splits, small numbers and filler sounds do not count as differences.
5. The pronunciation assessment is given the sentence, so it only ever *doubts* a mismatch; it never creates one. A word is marked **uncertain** (and left out of the accuracy either way) when:
   - Azure heard it clearly although the transcript missed it or has something else;
   - Azure found it said but mispronounced where the transcript has another word;
   - the heard word sounds almost the same (CMU dictionary check);
   - it is a technical term with something heard in its place.
6. Word accuracy = correct ÷ (words − uncertain). Coverage and the omission, substitution and insertion rates are stored alongside it. Pronunciation scores are shown separately and never mixed into accuracy.

**Feedback.** At most two items: one listening point (a dropped chunk, a content word, or weak forms) and one pronunciation point (the clearest-scoring problem word, if Azure assessed it). Each item has a 🔊 to hear the word on its own. The reveal shows:
- the sentence;
- its Chinese (the existing translation endpoint);
- what was recognised;
- the word-by-word comparison.

**Interaction (revised after first use).** Per sentence the learner listens, speaks and reads the result; ideally that takes no key presses, at most one.
- Recording starts by itself when the reading ends.
- A pause ends it: `vad.js`, 1.5 s, or 3 s before 70 % of the expected speaking time, which comes from the reading's length.
- The recording is sent at once.
- Space replays before the first word; Esc drops the recording and starts again.
- In the feedback, Enter goes to the next sentence (which plays by itself) and R says it again (recording at once, no replay).
- If nothing is said for 15 s, recording stops without sending anything.

**Attempts.** Rows are only ever inserted. Attempt 1 in a session is the first submission, made before the sentence was shown. Later attempts are coached retries, stored and labelled separately and compared with attempt 1. Plays are counted when the audio actually starts. For attempt 1, replays = plays − 1 (first listen excluded); a retry's plays all count. First-play time, last-play time, time from first play to recording, and recording length are stored. First-listen accuracy (section 4) is not measured in the MVP.

**Failures.** None of these saves anything or counts as an error:
- the recogniser fails: the recording stays on the page and can be submitted again;
- the recogniser hears no text: the learner is asked to record again;
- the microphone is denied or unavailable: a plain message says what to do;
- the pronunciation assessment fails: listening accuracy is still evaluated, and the feedback says that pronunciation was not assessed.

**Not in the MVP.** Replaying a difficult segment (there is no segment audio). Levels 4–5. A one-play diagnostic. Per-word recogniser confidence (Azure's short-audio API in simple format does not return it).
