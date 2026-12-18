# Dicta — Product Vision & Development Direction

**Version:** 1.2  
**Date:** December 17, 2026  
**Status:** Product direction

For training-level behaviour and pass criteria, [UNITS.md](UNITS.md) takes precedence over this document (see Section 11).

---

## 1. Product Vision

Dicta is a personalized English interview training system designed to help experienced technology professionals communicate their technical expertise confidently and effectively in English.

The goal is not simply to improve English proficiency.

The goal is to help users successfully work and interview in English-speaking technology environments.

For Dicta's initial target user, the primary objective is:

> Become capable of succeeding in Senior Machine Learning Engineer and AI Engineer interviews in North America through clear, natural, and technically accurate English communication.

Dicta should bridge the gap between knowing something technically and being able to explain it naturally in English.

## 2. Target User

The initial target user is an experienced software and machine learning engineer whose technical knowledge is stronger than their current English communication ability.

Typical characteristics:

- Has substantial professional engineering experience.
- Understands technical concepts but may struggle to explain them spontaneously in English.
- Can recognize many English words in writing but may not recognize them quickly in natural-speed speech.
- Needs to handle technical interviews, behavioural questions, follow-up questions, and workplace discussions.
- Wants practical communication ability rather than academic English or accent perfection.

Initial target roles:

- Senior Machine Learning Engineer
- AI Engineer
- Machine Learning Engineer
- Applied AI Engineer

## 3. Core Learning Principles

### 3.1 Communication over language perfection

Prioritize successful communication over perfect grammar or pronunciation.

The system should help users explain technical ideas, organize answers, respond to questions, and take part in conversations.

### 3.2 Listening and spontaneous speaking first

The main learning priorities are:

1. Real-time listening comprehension.
2. Spontaneous speaking.
3. Clear technical explanations.
4. Natural and functional expressions.
5. Pronunciation improvement where it affects intelligibility.

Accent imitation is not a primary objective.

### 3.3 Sound-to-meaning training

A key challenge is that users may recognize a word when reading but fail to recognize it in natural-speed speech.

Dicta should repeatedly expose users to realistic spoken English and train the connection between sound and meaning.

Training should include:

- Natural-speed questions and answers.
- Repeated listening.
- Shadowing.
- Listening without visible text.
- Understanding spoken follow-up questions.
- Responding without preparing a written answer first.

### 3.4 Feedback right after each answer

AI should give practical feedback as soon as the user finishes an answer. It never interrupts an answer in progress.

When users struggle, Dicta should:

- Identify the most important communication problems.
- Explain difficult points in Mandarin when necessary.
- Suggest natural, functional C1-level expressions.
- Avoid unnecessarily complicated or overly native-sounding language.
- Ask users to answer again in their own words rather than simply reading a corrected answer.

### 3.5 Personal experience must remain authentic

Dicta must never invent the user's professional experience, project ownership, responsibilities, metrics, or achievements.

For personal project and behavioural questions, all improvements must be grounded in confirmed real experiences.

---

## 4. Product Experience: Five-Level Training System

Dicta uses five progressive training levels.

Levels 1–3 provide a coaching experience: learning, practising, receiving feedback, and improving.

Levels 4–5 provide an interview experience: answering independently and handling real-time interactions.

These are descriptions of the learning experience, not separate application modes. No Coaching/Interview mode switch should be implemented.

The detailed rules and pass criteria are defined in `docs/UNITS.md`, which is the authoritative specification for the five levels.

**Update (December 17, 2026):** A full three-part session (quick questions, a long answer, follow-ups; 10–15 minutes) is used as a test. It runs weekly and replaces the monthly assessment. Daily practice is a single-question loop: answer, get at most two pieces of feedback, repair, answer again, then retest cold a few days later. Levels 1–2 become repair tools inside that loop rather than gates that must be passed first. See `docs/UNITS.md` Part 4.

### Level 1 — Shadowing

**Objective:** Improve listening familiarity and spoken delivery.

Users listen to a standard recording and repeat the sentence.

Core capabilities:

- Play standard audio.
- Record the user's voice.
- Compare pronunciation and fluency.
- Replay and practise again.

This level is already implemented.

### Level 2 — Recall

**Objective:** Retrieve English expressions from meaning rather than visual text.

Users see a Chinese meaning or communication scenario and express it in English.

Core principles:

- Exact wording is not required.
- AI evaluates whether the intended meaning is communicated.
- Users should not see the original English sentence before answering.
- Failed attempts should provide a natural reference expression.
- Users should try again in their own words.

This level is already implemented. The existing recall system and AI judgment should be reused.

### Level 3 — Presentation / Card Explanation

**Objective:** Explain technical concepts using visual materials.

The initial material comes from the user's own Video Recommendation System Design presentation.

The presentation contains 16 slides. After excluding the cover and agenda, slides 3–16 will be converted into approximately 25 training cards.

Each card contains:

- A technical diagram or slide.
- Three key English talking points.
- An opportunity to explain the content verbally for approximately 30 seconds.

The key talking points remain hidden until the user finishes speaking.

If the user cannot explain the slide, they can reveal the talking points and try again.

The attempt counts as practice but does not count as passing the level.

The cards and talking points are drafted by AI and confirmed by the user before use. They live in the private content folder, not in this repository.

**Implementation status:** Design finalized in `docs/UNITS.md` Section 3a. Code implementation has not started.

### Level 4 — Complete Interview Answer

**Objective:** Answer interview questions independently and coherently.

Users listen to a question and give a complete answer, typically lasting 1–2 minutes.

Question categories:

- System Design
- Technical Questions
- Behavioural Questions
- Personal Project Questions (a later delivery, once the material is ready; see UNITS.md §8)

The default experience must be audio-first:

- Play the question without displaying its text.
- Allow users to replay the question.
- Provide an option to reveal the text.
- Record the listening count and whether the text was revealed.

If the user reveals the question text, the attempt must not be treated as a pure listening-comprehension result.

Technical answers should be evaluated on whether the core question was addressed and whether there are obvious technical errors.

Behavioural answers should be evaluated on whether the situation, actions, and results are communicated clearly.

Personal project answers must reflect confirmed real experience.

### Level 5 — Follow-up Interaction

**Objective:** Handle dynamic interview conversations.

After the user answers a question, AI generates one or two follow-up questions based on the actual response.

The interaction should be audio-first, without displaying the follow-up question text by default.

The system should train users to:

- Clarify questions.
- Provide additional details.
- Explain technical trade-offs.
- Respond to challenges.
- Politely disagree.
- Correct themselves.
- Admit when they lack direct experience.
- Maintain a natural conversation.

Follow-up questions must be contextual, not randomly selected from a fixed list.

---

## 5. Interaction Expressions

Dicta should maintain a reusable collection of practical conversational expressions.

Examples include:

- Asking for time to think.
- Confirming understanding.
- Structuring an answer.
- Clarifying expected answer depth.
- Politely disagreeing.
- Correcting oneself.
- Explaining unfamiliar experience honestly.
- Summarizing and transitioning.

The initial collection is maintained in `builtin/interaction.md`.

These expressions should occasionally come up in Level 5 scenarios so users can practise using them naturally.

---

## 6. Content Strategy

### 6.1 Personal content

Personal technical material comes from the user's own projects, slides, and professional experience.

The specific topics and project details live in the private local content folder and must not be committed to this public repository.

### 6.2 General interview content

General interview material can be developed from:

- Public interview preparation resources.
- Public technical documentation.
- Public engineering discussions.
- Independently written interview questions.
- AI-generated variations of validated questions.

Possible research sources include Exponent, Interviewing.io, Pramp, Glassdoor, and public mock interviews.

Content should be independently summarized and organized. Do not reproduce substantial copyrighted material.

### 6.3 AI-generated content

AI should help generate:

- Alternative question formulations.
- Contextual follow-up questions.
- Reference technical answers.
- Natural spoken-English expressions.
- Personalized feedback.

AI-generated content should be grounded in validated technical knowledge and the user's actual experience.

Behavioural reference stories must not be fabricated.

---

## 7. Feedback and Evaluation

Feedback should be practical and concise.

Each attempt separates feedback into two columns.

### Content

Whether the answer communicates what was needed:

- Technical: Was the core question answered? Are there obvious technical mistakes?
- Behavioural: Are the situation, actions, and result clear?
- Personal project: Does the explanation accurately reflect the user's experience?
- Presentation: How many key points were covered?

### Language

- Pronunciation and intelligibility.
- Fluency.
- Grammar.
- Naturalness.
- Clarity and organization.
- Appropriate conversational expressions.

Azure pronunciation assessment provides pronunciation and fluency signals. AI evaluates meaning, naturalness, grammar, and communication effectiveness.

### Feedback constraints

- At most two important suggestions per attempt.
- Do not overwhelm users with minor corrections.
- Show improved natural expressions directly.
- Do not simply repeat the user's incorrect sentences.
- Ask the user to answer the same question again after feedback.
- Do not require users to read the suggested answer word for word.
- Do not introduce a single overall score as the main measure of progress.

The five-level system uses pass/fail progression.

---

## 8. Progression and Training Queue

Dicta guides users through training automatically.

The home page puts **Today's Training → Continue** first.

Users should not need to select individual exercises or decide what to practise next.

Core rules:

- Each level allows at most two attempts per item in a session.
- Failed items enter a review queue.
- Review items get priority in the next day's training.
- Level 3 does not depend on Levels 1 and 2, because the presentation material is already familiar to the user.
- System design questions become available after the user passes Level 2 of the corresponding unit.
- Behavioural questions are available from the beginning.

The existing progress page should be reused. Do not introduce a separate dashboard.

---

## 9. Progress Measurement

Dicta should measure whether users are becoming more capable of communicating in English.

Useful signals include:

- Listening comprehension.
- Ability to answer without reading.
- Response fluency.
- Speech duration.
- Hesitation and pauses.
- Ability to explain technical concepts.
- Ability to handle follow-up questions.
- Improvement in recurring language problems.

For Level 4, record:

- Number of question replays.
- Whether the question text was revealed.
- Whether the answer was completed.
- Transcript and relevant speaking metrics.

Do not build rankings, leaderboards, or complex analytics dashboards at this stage.

### Baseline assessment

Before Level 3 implementation begins, the user records the existing three-question assessment, and its results are preserved:

- Original audio recordings.
- Transcripts.
- Available speaking metrics.
- Assessment date.
- Assessment version.

This baseline is the reference for judging future improvement.

---

## 10. Existing Technical Architecture

Dicta evolves incrementally on its existing architecture.

Do not rebuild the application or migrate frameworks merely for modernization.

Current technology stack:

| Layer | Technology |
|---|---|
| Backend | Python + Flask |
| Frontend | Vanilla HTML / CSS / JavaScript |
| Database | SQLite |
| Recording | MediaRecorder |
| Voice activity detection | Custom JavaScript VAD |
| Speech recognition | OpenAI transcription / browser recognition |
| Text-to-speech | Azure / OpenAI |
| Pronunciation assessment | Azure Speech SDK |
| AI evaluation | OpenAI Responses API |
| Deployment | Docker + Gunicorn |

Important existing modules:

| File | Responsibility |
|---|---|
| `app.py` | Flask API |
| `db.py` | SQLite and training records |
| `parser.py` | Markdown parsing |
| `units.py` | Training units and cards |
| `judge.py` | AI recall evaluation |
| `assess.py` | Fixed assessment questions |
| `stt.py` | Speech-to-text |
| `tts.py` | Standard audio generation |
| `pronounce.py` | IPA and phoneme comparison |
| `static/app.js` | Frontend interactions |
| `static/vad.js` | Voice activity detection |
| `static/azure.js` | Azure speech assessment |
| `templates/index.html` | Main interface |

Existing features should be reused wherever possible.

Any new data requirement must be checked against the actual SQLite schema and existing APIs before implementation.

In particular, existing assessment fields such as `listens` and `text_shown` must not be assumed to support Level 4 training records.

---

## 11. Documentation Authority

Dicta keeps three main product documents.

### `docs/VISION.md`

Defines the product vision, target users, long-term objectives, core learning principles, product direction, and high-level architecture principles.

### `docs/UNITS.md`

Defines the five training levels, detailed interaction behaviour, pass/fail criteria, training progression, feedback rules, and unit-level implementation requirements.

For training-level behaviour, `UNITS.md` takes precedence over `VISION.md`.

### `docs/PRD.md`

Preserves the historical product requirements and how they evolved from earlier versions.

It should not introduce a competing set of training-level rules. It links to `VISION.md` after its historical sections.

### Implementation truth

Code represents the current implementation state. Documentation represents intended product behaviour.

If code and documentation differ, developers and AI coding agents must identify and report the discrepancy rather than assume a documented feature has been implemented.

---

## 12. Development Priorities

Development proceeds incrementally.

**Design before code.** Before any code for a delivery is written, write the design note that UNITS.md §8 requires and wait for the user to confirm it.

### Priority 0 — Preserve the baseline

Before implementing Level 3:

- The user records the existing three-question assessment.
- Export the results, preserving audio, transcripts, metrics, date, and version.
- Confirm the baseline can be retrieved later.

### Priority 1 — Delivery 2: Level 3 and Level 4

Delivery 2 in UNITS.md §8 covers Levels 3 and 4 together with the two-column feedback.

- **Level 3 Presentation:** the slide-based technical explanation. Reuse the existing recording, playback, STT, and AI evaluation. The cards and talking points must be drafted and confirmed before this level is useful.
- **Level 4 Complete Answer:** system design and behavioural questions only; personal project questions come in a later delivery. Audio-first interaction, replay, text reveal, recording, and concise evaluation.

### Priority 2 — Delivery 3: Level 5 Follow-up Interaction

Contextual AI-generated follow-up questions and conversational evaluation.

### Priority 3 — Refinement

Improve content quality, feedback usefulness, progress measurement, and the overall training experience based on actual use.

After each delivery, use it in real practice for about a week before deciding on the next iteration.

---

## 13. Product Success Criteria

Dicta is successful when the user can:

1. Understand natural-speed interview questions without relying on visible text.
2. Explain complex ML and AI concepts clearly in English.
3. Deliver structured answers without memorizing scripts.
4. Discuss real engineering projects confidently.
5. Respond naturally to unexpected follow-up questions.
6. Clarify, disagree, and correct themselves professionally.
7. Demonstrate their actual technical ability in English-speaking interviews.

Ultimately:

> Dicta should help users turn their existing technical expertise into successful English communication.

The product should optimize for real-world interview and workplace performance, not time spent inside a language-learning application.
