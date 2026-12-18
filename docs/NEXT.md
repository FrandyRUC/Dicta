# Dicta — where things stand and what comes next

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
| Three ways in (quick questions / one full answer / both); Part 1 plays the next question at once and judges in the background; shorter Part 1 feedback | this PR, UNITS section 52 |

## Next, in this order (agreed with the user)

1. **Use the simplified app for about a week** (done in code, UNITS section 51). Then ask the user how the daily line, the repair step and the card questions feel, and fix what he reports before starting step 2. Not yet checked with real Azure and OpenAI calls: the repair step's scoring and judging.
2. **Weekly test session** — UNITS sections 29 and 35: once a week on one topic, Part 1 + Part 2 + Part 3, 10–15 minutes; report = main problem + what to practise next + the five scores. The baseline (three fixed questions, section 47) stays and is re-recorded about every 4 weeks.
   - **Five scores** like ELSA — pronunciation, fluency, intonation, grammar, vocabulary, each 0–100, shown separately (no total) — appear only in the weekly test report, not in daily feedback, which stays at two marks.
   - Pronunciation, fluency, intonation: Azure pronunciation assessment, unscripted (no reference text), accuracy / fluency / prosody scores, HundredMark; prosody is en-US only; use continuous mode for audio over 30 s. The browser already loads the Azure Speech SDK for level 1 (`static/app.js`, "scoring: Azure pronunciation assessment").
   - Grammar, vocabulary: Azure's content assessment was retired in July 2025, so score these with the LLM judge against a written rubric, returning 0–100 and a CEFR band.
   - C1 target: ELSA maps its score to CEFR as B2 63–76, C1 77–86, C2 87–100. Dicta's scores are on a different scale, so calibrate: for the first two weeks the user also does an ELSA free-speaking session on the day of the weekly test and both are compared; ask the user for his current ELSA sub-scores as the starting point.
   - Show the trend per week against the C1 line.
3. **Part 3 follow-ups (level 5)** — UNITS section 36, first inside the weekly test, later possibly after a daily Part 2 answer: interviewer role by question type (Amazon Bar Raiser-style for behavioural, senior recommender-systems engineer for recommender questions and cards, senior engineer of the field otherwise); pick a concrete claim from the transcript, then ask; drill one thread two or three levels; one short question at a time; audio only; aim for 2–3 s latency; evaluate on 10 real answers before shipping.

Rule for anything after that: add only what a week of real use shows is missing, and remove something whenever a feature is added.

Also open: system design questions for Part 2 (`questions.md` in the private content folder, format in UNITS section 37) — none written yet, so Part 2 offers behavioural questions and cards. Not yet checked with real OpenAI calls: how long the Part 2 judge takes and how good its marks are.

## How each score is trained (for the report)

| Score | C1 looks like | Trained by |
|---|---|---|
| Pronunciation | every word clear, never misheard | level 1 shadowing with Azure; misrecognised words practised on their own |
| Intonation | stress and rise and fall, not flat | imitating the model audio in level 1 |
| Fluency | pauses are for ideas, not for words | Part 1 reaction time; Part 2 redo; long-pause count going down |
| Grammar | no errors that affect meaning; the same error does not repeat | minimal-edit marks; recurring errors tracked and checked at retest |
| Vocabulary | precise, natural collocations rather than rare words | corrected phrases fed back into the expression bank and retested |
