# Dicta — Product Architecture

Status: agreed product direction; implementation is staged. This document defines the product architecture, while docs/UNITS.md remains the source of truth for detailed exercise mechanics and pass criteria.

## 1. Product definition

Dicta is a personal AI-powered spoken-English training system for technical professionals.

- **Long-term goal:** help a technical professional communicate confidently in English throughout their career: interviews, technical meetings, presentations, design discussions, and day-to-day collaboration.
- **Current-stage goal:** improve technical interview English so the learner can understand interview questions at natural speed, respond promptly, explain real experience clearly, and handle follow-up questions.
- **Current user:** one learner (the product owner). Optimize for this learner's real progress, not for multi-user onboarding, monetization, or generalized market coverage.

The first release should focus on interview English for ML Engineer, AI Engineer, and recommendation-systems roles. This is a deliberate starting scope, not a permanent product boundary. The question bank is **personalized for the current learner**, based on their target roles, actual work history, projects, strengths, and observed language gaps. It is not intended to be a generic public question bank at this stage. Broader question-bank design and validation with other people can happen later, if and when Dicta expands beyond its current single user.

## 2. Product principles

1. **Train usable communication, not test-taking tricks.** The goal is to understand and respond in a real conversation, not memorize model answers.
2. **Speaking and listening come first.** Reading, vocabulary, and shadowing support oral communication; they are not the main outcome.
3. **Use authentic technical and personal material.** Questions should reflect real role requirements and the learner's actual projects and experience. Never invent experience for the learner.
4. **Diagnose before assigning more practice.** Use observed mistakes, response latency, retests, and periodic assessments to identify what to practise next.
5. **Keep feedback actionable and humane.** Daily feedback should prioritize the single most consequential improvement rather than listing every detected error. Explain it clearly, offer a practical better expression or strategy, and give the learner a chance to try again. Surface additional corrections progressively or only when requested. Acknowledge good answers without inventing faults. Avoid overwhelming the learner with scores, corrections, or criticism.
6. **One coherent learning path.** The app should make the next useful action obvious without requiring the learner to configure a complicated study plan.
7. **Design for human nature and long-term use.** Respect the learner's attention, motivation, time, confidence, and cognitive load. Make progress feel achievable; avoid overwhelming feedback, guilt-inducing streak mechanics, unnecessary friction, and mandatory-feeling quotas. A product that people can comfortably return to is more valuable than one that maximizes short-term activity.
8. **Expand only when real use justifies it.** Add a capability when the current workflow demonstrates a genuine gap; remove or simplify something when adding complexity.

## 3. Platform and product experience

- **Web first:** the current product is a desktop-friendly web application. The first-stage design and implementation should optimize for the web; a dedicated mobile app is a later consideration, not a current requirement.
- **Responsive where practical:** the web experience should remain usable on a phone browser, but do not let native-app requirements drive current architecture.
- **Navigation:** use four product areas: Courses, Practice, Mock Interview, and Progress. Courses may retain a visible entry and lightweight page shell, but course content and curriculum functionality are deferred. The first implementation priority is to make one genuinely effective Practice loop reliable: understand the spoken question, answer aloud, receive focused feedback, repair the expression, retry, and later demonstrate retained improvement in a retest. Build Mini Mock on top of that proven loop.
- **Home page:** provide a clear starting point into Practice and Mini Mock, with concise learning status and recent activity where supported by real data. Do not make a new adaptive 20–30-minute daily session the centre of the product before the core practice and mock flows are proven.

## 4. Product areas and navigation

The top-level navigation has four areas. Their jobs must remain distinct:

| Area | Purpose | First-stage scope |
|---|---|---|
| **Courses** | Explain what to learn and in what order | Keep the navigation entry and existing page shell where practical. Defer building course content, curriculum progression, and course-management features. |
| **Practice** | Train a specific skill using the question bank | Core priority: browse/select a question or practice set, answer, receive focused feedback, repair, retry, and retain the result for spaced retesting. |
| **Mock Interview** | Check performance in a realistic sequence | Build a **Mini Mock**: Part 1 quick questions + a Part 2 full answer + interviewer follow-up questions (Part 3). It should feel like one continuous interview, with consolidated feedback/reporting after the session. |
| **Progress** | Understand what has improved and what needs work | Show trustworthy practice history, retest outcomes, and mock reports. Avoid unsupported aggregate scores. |

### Practice: training, not testing

Practice is the question-bank experience. The learner can work on a particular question type, topic, or skill, and benefit from coaching during the process.

- **Part 1 — Quick Questions:** short, natural-speed questions; concise spoken responses; response latency and listening comprehension matter.
- **Part 2 — Full Answer:** one interview question answered in a structured, sustained response.
- The answer loop is: listen to the question → respond → receive focused feedback → repair the most important issue(s) → answer again → schedule/revisit for retest.
- Organize the personalized question bank on two independent dimensions:

  - **Topic:** Behavioural, Recommendation Systems, ML System Design, ML/AI Fundamentals, Project Deep Dive.
  - **Practice Type:** Part 1 Quick Questions, Part 2 Full Answer.

  A topic can contain both practice types where appropriate. Do not make Part 1 and Part 2 the only top-level categories. Keep selection simple; the app should still help the learner choose what to practise.
- Practice is allowed to pause, replay, reveal a hint where the exercise design permits it, repair, and retry. These are learning aids, not test conditions.

### Mock Interview: assessment in context

Mini Mock is not merely two practice buttons combined. It is a coherent, lightly structured interview simulation:

1. A Part 1 segment with a small sequence of quick questions.
2. A Part 2 segment with one full answer.
3. Part 3 follow-ups generated from the learner's actual answer, probing a concrete claim, decision, trade-off, result, or unclear point.
4. A consolidated session report after the interview sequence.

During Mini Mock, avoid interrupting the learner with coaching after every answer. Preserve the interview flow and provide the main feedback after the session. Follow-ups should be grounded in what the learner actually said; never invent personal experience or ask about details not present in the answer. The existing Part 3 follow-up design in docs/UNITS.md section 36 remains the detailed reference.

The first Mini Mock can remain short (the existing 10–15-minute test-session concept) rather than attempting a 45–60-minute full interview. A longer mock is a later possibility, not a first-stage requirement.

### Courses: visible, but deferred

Keep Courses in the navigation so the product has a coherent long-term structure. In the current stage it can be a lightweight placeholder or existing shell. Do not block Practice or Mini Mock on designing a complete curriculum, course progress model, or course authoring system.

### Home page

The home page should orient the learner and provide clear routes into Practice and Mini Mock. It may show concise status and recent activity only when supported by existing reliable data. It should not invent course progress or skill scores, and it should not force a daily quota.

The previously discussed **20–30 minutes** is a flexible suggested daily learning window, not a fixed session length or a requirement that every day must contain a prescribed adaptive plan. Existing practice options may be shorter; the learner can choose to continue. Do not build a new scheduler just to fill the time.
## 6. Current-stage curriculum

Start narrow and go deep. The initial curriculum and question bank are personalized for this learner's technical interview goals, especially ML/AI and recommendation-systems roles. Questions should be selected and adapted around the learner's target job descriptions, real projects, experience, and current weaknesses—not treated as a fixed universal syllabus. The topic list below is an organizing framework; the actual questions and their priority should be chosen for the learner.

1. **Interview communication foundations**
   - Clarifying a question, buying thinking time, structuring an answer, checking alignment, correcting oneself, and acknowledging uncertainty.
2. **Behavioural interviews**
   - Project ownership, difficult decisions, conflict, failure, collaboration, leadership, and impact.
3. **Machine learning and AI**
   - Models, training, evaluation, data, deployment, and trade-offs.
4. **Recommendation systems**
   - Retrieval, ranking, CTR/CVR, feature engineering, multi-task learning, online serving, experimentation, and system trade-offs.
5. **ML system design**
   - Requirements, architecture, data pipelines, model lifecycle, serving, reliability, latency, and evaluation.
6. **Project deep dives**
   - Explain the learner's own work, defend decisions, quantify impact where evidence exists, and handle increasingly specific follow-ups.

Each course can later contain modules and practice units. A unit may include a listening prompt, an interview question, useful expressions, a speaking task, feedback criteria, and follow-up questions. For the current single-user version, the question bank should be curated and refined around the learner's personal goals and real experience. The learner may add, edit, prioritize, or retire questions as their job-search focus changes. Do not spend time designing a generic multi-user content marketplace or standardized question taxonomy yet. The exact content schema should be designed separately before implementation.

## 7. How existing Dicta capabilities fit

Do not discard the existing training engine. Reposition it under the proposed information architecture.

| Existing capability | Proposed home | Role |
|---|---|---|
| Part 1 quick questions | Practice; also used in Mock Interview | Listening comprehension, fast response, concise answers |
| Part 2 full answer | Practice; also used in Mock Interview | Structured 1–2 minute spoken answers |
| Part 3 follow-ups | Mock Interview initially; selected drills may later appear in Practice | Spontaneous interaction and defending an answer |
| Repair | Practice, as a step in the answer loop | Fix the most important language issues |
| Retest (3 days / 2 weeks) | Practice, scheduled by the system | Check whether learning is retained |
| Sentence/expression library | Practice | Optional supporting material, not a competing daily workflow |
| Baseline/weekly assessment | Progress | Periodic measurement, not daily scoring |

The existing Part 1 and Part 2 exercise mechanics should be reused where appropriate, but the product navigation should distinguish Practice from Mock Interview. The current home-page shortcuts are implementation-era entry points, not the final information architecture. Do not treat the old 'both' shortcut as the definition of Mini Mock until Part 3 follow-ups and a consolidated report are included.

## 8. Progress and assessment

Progress should reflect practical communication ability rather than activity volume alone.

Potential dimensions:
- **Listening comprehension:** whether the learner understood what the interviewer asked.
- **Response latency:** time from the end of the question to the first meaningful response.
- **Fluency:** ability to sustain an answer without excessive word-searching pauses.
- **Language control:** grammar, vocabulary, pronunciation, and natural phrasing.
- **Answer quality:** relevance, structure, clarity, and completeness.
- **Technical accuracy:** correctness of the technical explanation.
- **Interaction:** ability to clarify, respond to challenges, and handle follow-up questions.

**Decided 2026-12-18: the learner's level is shown on the CEFR scale (B1, B2, C1, C2) with one composite 0–100 estimate, target C1 for interviews** (details in UNITS section 59). This supersedes "do not show a single overall score" below for the Today and Progress pages; daily per-answer feedback still has no score.

**Use a 0–100 scale where a score is meaningful.** Numeric scores make progress easier to see over time, which is important for this learner. Show separate scores for distinct dimensions (for example, listening comprehension, fluency, grammar, vocabulary, and answer quality) rather than relying only on one overall number. Do not show a single overall score in the current stage. Do not imply false precision: scores need consistent rubrics, comparable tasks, and trend context. Keep brief daily corrections actionable and limited to the highest-impact issue; use fuller score breakdowns in periodic assessments and mock-interview reports. Present feedback progressively so the learner can absorb and apply it rather than face a long list of shortcomings. Track response time and technical accuracy alongside scores, since they are not adequately represented by a language score alone.

## 9. Long-term expansion

Only after the interview-focused product works well should Dicta expand to:

- Technical meetings and design discussions
- Project updates and status reporting
- Technical presentations and demos
- Cross-team collaboration and stakeholder communication
- Everyday professional conversations

These are future curriculum domains, not current implementation requirements.

## 10. Explicit non-goals for the current stage

- Multi-user accounts, teams, social features, or public course marketplaces
- A generic question bank intended to serve every technical candidate; the current bank is personal and tailored to the product owner
- Subscription, payment, or monetization features
- Writing courses
- General English for every learner profile
- A large AI-agent architecture before the core learning loop proves useful
- Rebuilding the UI solely to resemble another app
- Adding features without evidence from actual use
- Engagement mechanics that exploit anxiety, guilt, or fear of losing a streak
- Showing every detected language error at once or treating every minor imperfection as equally important

## 11. Definition of a successful first learning loop

The first meaningful product milestone is not a feature-rich interface. It is a learner completing a real cycle:

1. Hear and understand an interview question at natural speed.
2. Give a spoken answer.
3. Receive focused, accurate feedback on the most important improvement.
4. Repair the expression and answer again.
5. Return for a later retest and demonstrate that the improvement was retained.

Implementation should prioritize the reliability and learning value of this cycle over adding navigation, dashboards, scores, or breadth. A retest that cannot be compared meaningfully with the original attempt does not yet prove improvement.

## 12. Suggested sequence

1. **Practice end-to-end:** refine the question-bank experience and make the answer → focused feedback → repair → retry → retest loop reliable for Part 1 and Part 2.
2. **Mini Mock:** connect Part 1 + Part 2 + answer-grounded Part 3 follow-ups into one continuous 10–15-minute interview simulation, followed by a consolidated report.
3. **Progress:** surface trustworthy practice and Mini Mock outcomes so the learner can see retained improvement.
4. **Courses:** keep the navigation/page shell, then build the curriculum when the practice and mock workflows demonstrate what course structure is actually needed.
5. Expand to workplace communication only when the interview stage is delivering clear value.

## 13. Decisions still to make before implementation

- Exact visual treatment of the four navigation areas and the lightweight Courses placeholder.
- The question-bank browsing and selection experience for Practice, using the agreed Topic × Practice Type dimensions.
- The precise Mini Mock question counts, timing, follow-up depth, and consolidated report format.
- Which existing home-page status metrics are reliable enough to show.
- The scoring rubric for each 0–100 dimension, how to keep scores comparable over time, and whether to include a secondary overall score.
- The first course/module hierarchy and the order of topics.
- How the learner's personal question bank is curated, updated, and connected to courses and practice sessions.
- How a course unit maps to existing question records and practice scheduling.
- Which assessment dimensions can be measured reliably with current Azure/OpenAI integrations.
- Which existing Part 3 follow-up mechanics can be reused directly in Mini Mock, and what session-level orchestration is still missing.

These decisions should be discussed and recorded before changing application code. The existing repository working agreement remains in force: update the relevant design document first, get the user's confirmation, then implement on a branch and open a PR for the user to merge.
