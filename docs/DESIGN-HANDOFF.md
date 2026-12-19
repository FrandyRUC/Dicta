# Dicta — Product Design & Interaction Handoff

> This is the visual and interaction target for the next implementation phase. It supplements (does not replace) `docs/VISION.md`, `docs/PRODUCT-ARCHITECTURE.md`, and `docs/UNITS.md`. If there is a conflict, detailed learning mechanics in `UNITS.md` and the product boundaries in `PRODUCT-ARCHITECTURE.md` win.

## 1. Product in one sentence

Dicta is a calm, voice-first English training workspace for technical interview communication. It helps a learner understand a natural-speed question, answer aloud, receive one useful correction, repair it, retry, and later prove that the improvement stuck.

**Core product promise:** speak first; get coached; try again. Dicta is not a form where users type an essay for correction.

## 2. Visual direction

The approved visual direction is warm, restrained, spacious, and professional—not a gamified language-learning app and not a dense analytics dashboard.

### Design reference images

**Today and navigation — the target (product owner's reference, 2026-12-18)**

![Dicta Today page and sidebar](design/today-reference.png)

This image decides the navigation and the Today page: a left sidebar (Today, Learning Path, Practice, My Progress), a breadcrumb and streak at the top, a greeting, a "Your learning journey" card with the CEFR level, a recommendation card, a recent-improvement card, and the learning path by topic. It is a schematic: the layout is binding, the numbers in it are placeholders. Every number on the real page comes from saved records (UNITS section 59). Where it differs from the SVG below (top pill navigation), this image wins.

**Overall product screens (earlier reference; the session and feedback screens still apply)**

![Dicta product screens](design/product-overview.svg)

**The voice-first practice interaction**

![Dicta practice loop](design/practice-loop.svg)

These are design references, not screenshots of the current production UI. Implement the visual language and interaction hierarchy; do not copy placeholder content or treat the SVGs as production UI.

### Design tokens

| Token | Value | Usage |
|---|---|---|
| App background | `#F6F5F1` | Warm off-white canvas |
| Surface | `#FFFFFF` | Cards, menus, controls |
| Primary ink | `#202522` | Main text |
| Secondary text | `#78817B` | Supporting text |
| Border | `#E5E5DD` | Quiet separators |
| Primary green | `#0F6B5C` | Main actions, active states, progress |
| Green tint | `#E7F0EC` | Audio and coaching surfaces |
| Warm correction | `#B35A37` | Incorrect fragment only; do not overuse |
| Radius | 12–16px | Cards and controls |
| Layout | max-width 1180–1240px | Desktop content; fluid on smaller screens |

Typography: system sans-serif stack (Inter where available, then platform UI fonts). Use clear hierarchy, comfortable line-height, restrained weights, and tabular numerals for timers. Avoid tiny text and excessive uppercase labels.

### Layout and navigation

- Desktop-first responsive web app.
- Persistent **left sidebar** (see `today-reference.png`) with the Dicta mark and four product areas; tools (sentence library, self-check) below them:
  - **Today** — the next useful action and a concise recent-learning summary.
  - **Learning Path** — a lightweight course/path overview; content authoring and curriculum management are deferred.
  - **Practice** — topic × practice-type question bank and voice-first practice.
  - **Progress** — actual practice history, retest comparisons, and mock reports only.
- **Mock Interview** belongs as a clear action/entry within Today and/or Practice, and as a distinct assessment destination when implemented. Do not create a fifth crowded nav item if it harms the four-area hierarchy.
- Current legacy navigation can be migrated incrementally; do not break existing working routes.

## 3. Screen specifications

### A. Today

Purpose: answer “What is the next useful thing I can do?” within a few seconds.

Structure:
1. Top navigation.
2. One calm headline and one short explanatory line.
3. A prominent “Today's practice” card with the next topic or due practice, a concise description, and one primary **Continue practice** action.
4. A secondary recent-activity row with real data only.
5. A small, non-judgmental status summary where the backend has reliable data.

Rules:
- Do not make a large KPI dashboard.
- Do not invent streaks, scores, minutes, or learning gains.
- Do not force a daily quota or guilt the user for missing a day.
- One dominant action; secondary actions must not compete with it.

### B. Learning Path

Purpose: show the broad learning structure without becoming a course platform prematurely.

- Keep it visually lightweight.
- Show the agreed learning themes / sequence only when content exists.
- Clearly mark deferred or upcoming content without fake completion states.
- Do not build a course CMS, authoring system, lesson player, or progress model in this phase.

### C. Practice Library

Purpose: let the learner intentionally choose a topic and response format.

Two independent filters:
- **Topic:** Behavioural, Recommendation Systems, ML System Design, ML/AI Fundamentals, Project Deep Dive.
- **Practice Type:** Part 1 Quick Questions, Part 2 Full Answer.

Present question groups as spacious cards with clear metadata, question title/text, real learning state if available, and one clear Start action. Empty states must be honest and helpful. Do not create fake questions to fill empty topic combinations.

### D. Practice Session — highest-priority screen

The session must feel like a speaking exercise, not a document editor.

**Listen**
- Play the question in natural-speed English using the existing TTS service.
- Hide the question text by default to train listening.
- Offer replay and an optional “Show question text” control.
- Make playback state obvious.

**Answer**
- Start microphone recording using the existing browser recording implementation.
- Display clear recording state, elapsed time, and a restrained live level meter/waveform.
- Provide a large primary control to finish the answer; support the existing keyboard shortcut if reliable.
- Do not show a text area for composing an answer.
- Request microphone permission at the point of use and explain failures in plain language.

**Feedback**
- After upload/STT/judging, play one short spoken coaching cue automatically.
- On screen, show the transcript and highlight the most important correction(s) in context.
- Show the recommended natural expression and a concise explanation (Mandarin is acceptable when it makes the point clearer).
- Limit routine feedback to one priority; never overwhelm with a long grammar report.
- Allow replay of the user's original recording and the corrected expression.

**Repair**
- Let the user listen to the corrected expression.
- Let the user shadow it or say it again from memory.
- Keep this a short, guided repair step—not a separate lesson.

**Retry**
- Replay the original question.
- Record a fresh answer to the same question without showing the previous answer by default.
- Compare the first and second attempts using grounded evidence (e.g. whether the marked expression was corrected, clarity, pause patterns where measured).
- Save both attempts and retain the existing 3-day / 2-week retest schedule where applicable.

### E. Mini Mock / Mock Interview

Assessment, not coaching after every sentence.

- One short 10–15 minute interview sequence.
- Part 1: quick questions.
- Part 2: one full answer.
- Part 3: one or two follow-up questions grounded in the learner's actual response.
- Do not interrupt with teaching after every answer.
- At the end, provide one consolidated report with strengths, priority improvement areas, and actionable next practice.
- Reuse the same underlying question, recording, STT, judge, and report infrastructure where possible.
- Weekly Test is the recurring use of the same Mini Mock flow, not a separate product.

### F. Progress

- Show real attempts, dates, retest outcomes, and before/after examples.
- Show what has been retained, not just what has been clicked or completed.
- No single composite score, fabricated trends, or decorative charts without enough data.
- Empty and low-data states should remain calm and honest.

## 4. Interaction principles

1. **Voice is the primary input.** Text is used for the question (optionally), transcript, feedback, and correction—not answer composition.
2. **One primary action per state.** The user should never wonder what to do next.
3. **Progressive disclosure.** Hide optional detail until requested; default question audio first.
4. **Fast, natural feedback.** One spoken priority cue, then supporting visual detail.
5. **No dead controls.** Every visible button must work; otherwise do not render it.
6. **Respect state transitions.** Loading, recording, uploading, transcribing, judging, repairing, retrying, success, and failure each need explicit UI states.
7. **Recover gracefully.** Microphone denied, unsupported audio MIME, empty recording, network error, STT unavailable, judge unavailable, TTS failure, and navigation away during recording must not lose a saved attempt or falsely mark a failure as learner error.
8. **Accessible by keyboard and screen reader.** Visible focus, semantic buttons/labels, live announcements for state changes, adequate contrast, and reduced-motion support.
9. **Responsive.** On narrow screens, stack filters/cards and keep recording controls reachable without horizontal scrolling.
10. **Human pace.** No coercive streaks, quotas, countdown pressure, or shame-based copy.

## 5. Motion and micro-interactions

Use motion only to clarify state:
- Subtle fade/slide when moving between Listen, Answer, Feedback, Repair, Retry.
- A restrained pulse or level meter while recording.
- A small transition when a correction is highlighted.
- No confetti for routine actions, noisy gamification, or motion that distracts from listening.

Respect `prefers-reduced-motion`.

## 6. Existing implementation to reuse

The current repository is Flask + SQLite + vanilla JavaScript. Do not replace the stack or introduce React/Vue without explicit approval.

Existing foundations include:
- `app.py`: `/api/practice-bank`, `/api/answer-attempts`, `/api/tts`, speech token and existing practice endpoints.
- `static/answer.js`: Part 1 / Part 2 recording, MediaRecorder, audio level/VAD, STT upload, evaluation, feedback, repair and retry.
- `static/repair.js`: repair/shadowing workflow.
- `stt.py`, `tts.py`, `judge.py`: speech and AI services.
- `questions.py`: question definitions and metadata.
- `static/app.js`, `static/practice-bank.js`, `templates/index.html`, `static/style.css`: navigation and UI.

Before changing any of these, read the actual current files on the target branch. This inventory is a guide, not permission to assume current function signatures.

## 7. Implementation order and acceptance criteria

### Phase 0 — inspect before editing
- Read `docs/NEXT.md`, `docs/VISION.md`, `docs/PRODUCT-ARCHITECTURE.md`, `docs/UNITS.md`, this handoff, and the existing implementation.
- Confirm the target branch and current PR state.
- Map current routes, JS state machine, TTS/STT/judge/repair functions. Do not duplicate them.

### Phase 1 — finish one reliable Part 2 voice loop
Acceptance:
- A real question plays through TTS.
- The user records using the microphone (not a text box).
- Audio reaches the existing STT and judge pipeline.
- One short spoken priority cue plays after judging.
- The screen shows transcript, highlighted correction, natural alternative, and concise explanation.
- The learner can repair and retry the same question.
- Both attempts persist; system errors are not counted as learner failures.
- Microphone, upload, STT, judge, and TTS failure states are handled.
- `python -m pytest -q` passes and a real browser walkthrough is recorded in the PR.

### Phase 2 — polish Practice Library and navigation
- Apply the visual language in the SVG references.
- Keep Topic × Practice Type independent.
- Ensure every listed question can start the correct existing session.
- Add responsive and accessible states.
- Avoid redesigning unrelated legacy learning screens unless needed for consistency.

### Phase 3 — Mini Mock
- Build Part 1 + Part 2 + Part 3 + one final report.
- Reuse existing infrastructure and question bank.
- Test follow-up grounding against the actual transcript.

### Phase 4 — Progress and Learning Path
- Progress reads actual persisted records only.
- Learning Path remains a lightweight shell until real course content is agreed.

## 8. Engineering constraints

- Preserve Flask + SQLite + vanilla JS.
- Keep business logic in Python/service modules; keep UI state transitions explicit in JS.
- Reuse existing APIs and database records. Add migrations only when needed.
- Do not introduce mock data in production paths.
- Do not rewrite the app wholesale.
- Do not merge directly to `main`; work on a dedicated branch and open a PR.
- Run tests and report actual results. Never claim tests or browser checks passed unless executed.
- Keep PRs small, reviewable, and staged. No unrelated refactors.

## 9. Definition of done

The first delivery is done only when a learner can open Dicta, choose one real question, hear it, answer aloud, receive concise spoken and visual feedback, repair the expression, retry the same question, and see both attempts saved. A polished static mockup alone is not completion.
