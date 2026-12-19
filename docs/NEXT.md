# Dicta — where things stand and what comes next

## Design and implementation handoff

Before implementing new UI, read `docs/AI-IMPLEMENTATION-PROMPT.md` and `docs/DESIGN-HANDOFF.md`. The visual references are `docs/design/product-overview.svg` and `docs/design/practice-loop.svg`. These define the approved visual language and voice-first interaction target; they do not replace the exercise mechanics in `UNITS.md`.



Handoff note (updated 2026-12-17, evening). Read this first, then `docs/UNITS.md`:
part 6 decides what daily practice and the pages hold; parts 4–5 hold the rules for
Part 1 and Part 2. `docs/VISION.md` is the one-page why. Older documents are in
`docs/archive/` and are history only.

## Working agreements

- Discuss and write the design into `docs/UNITS.md` first; write code only after the user confirms.
- Work on a branch and open a PR; the user merges. Rebase onto the latest `main` before opening a PR.
- Docs in this repository describe the user generically: no personal background.
- English shown to the user is always correct; feedback on the user's own speech shows his words with the changes marked, plus the corrected version.
- Feedback per attempt stays small (at most two marks to fix); no single total score.
- Deploy: `docker compose up -d --build`. Tests: `python -m pytest -q`.

## Done

| What | Where |
|---|---|
| Levels 1–3 (shadowing, recall, talking about a slide card) | earlier PRs, UNITS parts 1–3 |
| Test session vs daily single-question loop, feedback rules, question order | UNITS part 4 (sections 29–37) |
| Level 4 = Part 2: one question, answer, feedback, repair, answer again, retest in 3 days then 2 weeks | PR #48, UNITS section 37; `questions.py`, `judge.judge_answer` / `judge_redo`, `db.answer_schedule` / `plan_answers`, `static/answer.js` (level 4 section) |
| Part 2 shows the whole transcript with every change marked, the corrected text (🔊), and an overall note | PR #50, UNITS section 37 |
| Part 1 design and question bank (32 questions, 8 topics) | PR #49, UNITS part 5 (sections 38–41), `builtin/quick.md` |
| Part 1 code | PR #51 |
| Simplification design: one daily line (Part 1 group + one Part 2 question), cards folded into Part 2, sentence practice moved to a library page, old docs archived | PR #52, UNITS part 6 (sections 42–50) |
| Simplification code: home, daily flow and summary, repair step (`static/repair.js`), cards as Part 2 questions, progress page, sentence library page, README rewritten | PR #53, UNITS section 51 |
| Three ways in (quick questions / one full answer / both); Part 1 plays the next question at once and judges in the background; shorter Part 1 feedback | PR #54, UNITS section 52 |
| All real answers count toward the level: baseline-test answers scored on save, earlier answers scored on request ("Score them", kept apart from the verdict), Azure pronunciation shown beside the CEFR score | UNITS section 62 |
| Part 1 answers scored on CEFR too (a group averaged counts once); group score in Part 1 feedback; score trend chart on My Progress | UNITS section 61 |
| Transcription by Azure, judging and translation by Claude, chosen in `.env` (STT_PROVIDER, JUDGE_PROVIDER, ANTHROPIC_API_KEY) | UNITS section 60 |
| Today page and left sidebar per `docs/design/today-reference.png`; CEFR level estimate (four judge scores, composite, target C1); bank-learned %, retest improvement, topic cards; Learning Path shell; level card on My Progress | UNITS section 59 |
| Listen & Repeat MVP: sentence-level listen → repeat → word-level comparison with uncertain marks → reveal → retry, sessions of up to 8 sentences from the sentence library, Levels 1–3, separate Azure pronunciation feedback (implemented on request ahead of the Practice priority) | `docs/LISTEN-AND-REPEAT.md` section 13; `listening.py`, `static/listen.js` |
| Part 2 voice loop per DESIGN-HANDOFF phase 1: one-priority feedback layout, English spoken cue (also after the retry), own-recording replay, retry hides the previous feedback and replays the question, upload retry, plain microphone errors, step bar, design tokens | UNITS section 58 |

## Next, in this order (updated 2026-12-18; agreed with the user)

The product architecture is in `docs/PRODUCT-ARCHITECTURE.md`; detailed exercise mechanics and pass criteria are in `docs/UNITS.md`, especially section 7. If older sections describe the previous home-page shortcuts, treat those as the current implementation history, not the target information architecture.

1. **Practice end-to-end — current development priority.**
   - Organize the personalized question bank by two independent dimensions:
     - Topic: Behavioural, Recommendation Systems, ML System Design, ML/AI Fundamentals, Project Deep Dive.
     - Practice Type: Part 1 Quick Questions, Part 2 Full Answer.
   - Make the core cycle reliable: hear and understand the question → answer aloud → receive focused feedback → repair → retry → later retest.
   - Validate real Azure/OpenAI integration, transcription and judging quality, failure states, and whether the retest can demonstrate retained improvement.
   - Do not start with a dashboard redesign or add features that do not strengthen this learning loop.

2. **Mini Mock.**
   - Reuse the existing weekly test-session concept; do not build a separate Weekly Test system.
   - One short 10–15 minute session: Part 1 quick questions + Part 2 full answer + Part 3 follow-ups grounded in the learner's actual answer + one consolidated report.
   - Keep the interview flow continuous; no coaching interruption after every answer.
   - Reuse and validate the Part 3 follow-up design in UNITS section 36.

3. **Progress.**
   - Show trustworthy practice history, retest comparisons, retained improvements, and Mini Mock reports.
   - No unsupported aggregate scores or invented progress metrics.

4. **Courses.**
   - Keep the navigation entry and lightweight shell. Defer course content and curriculum management until Practice and Mini Mock reveal what is genuinely needed.

5. **Later expansion.**
   - Workplace communication scenarios can follow only after interview practice is delivering clear value.
   - **Listen & Repeat:** MVP built 2026-12-18 at the user's request; see [`docs/LISTEN-AND-REPEAT.md`](LISTEN-AND-REPEAT.md) section 13. It is a separate sentence-level audio-first exercise, not a replacement for interview practice or shadowing. Next: validate it with real Azure calls and real use before extending it (longer levels, segment replay, a one-play diagnostic).

## Current implementation checks

- Existing Part 1 and Part 2 judging have not yet been validated end-to-end with real Azure/OpenAI calls in this updated product flow. Test latency, transcription quality, judge consistency, and graceful fallback before treating the loop as complete.
- The current question content is incomplete: system-design questions for Part 2 were previously noted as missing from the private content folder. Populate and review the first personalized question set across the agreed topics before claiming the taxonomy is fully usable.
- Existing 3-day / 2-week retest scheduling should be verified against actual attempt history and compared with the original answer, not just counted as another completed exercise.
- Existing home-page shortcuts (quick questions / one full answer / both) are implementation-era entry points. They are not the final Practice / Mini Mock navigation. The old “both” shortcut is not a Mini Mock until it includes Part 3 and a consolidated report.

Rule for anything after that: add only what real use shows is missing. Keep the product humane: no quotas, guilt-based streaks, or excessive correction lists.

## How each score is trained (for the report)

| Score | C1 looks like | Trained by |
|---|---|---|
| Pronunciation | every word clear, never misheard | level 1 shadowing with Azure; misrecognised words practised on their own |
| Intonation | stress and rise and fall, not flat | imitating the model audio in level 1 |
| Fluency | pauses are for ideas, not for words | Part 1 reaction time; Part 2 redo; long-pause count going down |
| Grammar | no errors that affect meaning; the same error does not repeat | minimal-edit marks; recurring errors tracked and checked at retest |
| Vocabulary | precise, natural collocations rather than rare words | corrected phrases fed back into the expression bank and retested |
