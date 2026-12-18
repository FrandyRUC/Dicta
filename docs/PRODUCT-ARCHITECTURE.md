# Dicta — Product Architecture Proposal

Status: proposal for discussion; no application code changes are included in this iteration.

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
- **Home page:** the agreed starting page follows a learning-app dashboard pattern: personal learning status at the top, today's recommended learning plan as the primary focus, then course progress and recent practice history. The main action should make it immediately clear what to do next. The dashboard should show a compact snapshot of learning status, a clear daily action, progress through the current interview-learning path, and recent activity. Illustrative status metrics may include a learning streak, recent skill scores, and practice time, but only show metrics that are reliable and useful.

## 4. Home page and daily learning plan

The home page's primary job is to answer two questions immediately: **How am I progressing?** and **What should I do today?** Keep the layout focused rather than turning it into a dense analytics dashboard.

Recommended hierarchy:
1. **Personal learning status:** a compact overview of meaningful recent progress. Potential indicators include learning streak, selected skill scores, and practice time; do not display vanity metrics or unreliable measurements.
2. **Today's Learning:** the most prominent section, with a short explanation of why these activities were selected and a clear start action.
3. **My Learning Path:** current course/path and completion progress, so the learner can see the broader direction.
4. **Recent Activity:** a small record of recent practice and results, with a way to revisit relevant feedback.

### Daily plan rules

- **Default duration:** design the daily plan for approximately **20–30 minutes**. This is a default target, not a hard limit. The learner can finish early or continue with extra practice.
- **Retest first:** include due spaced-repetition reviews (including the existing 3-day and 2-week retests) when they are due.
- **Target current weaknesses:** use recent practice and assessment evidence to select focused listening or speaking exercises for the learner's weakest meaningful dimensions.
- **Maintain course continuity:** include the next useful course activity when it supports the learner's current stage and does not displace higher-priority review.
- **Stay aligned with interview goals:** prioritize material relevant to the learner's target ML Engineer, AI Engineer, and recommendation-systems roles, including personal project deep dives.
- **Explain the recommendation:** make it understandable why an activity is in today's plan (for example, due retest, listening weakness, or next course unit).
- **Allow flexibility:** the learner may complete the recommended plan and stop, or choose to continue with additional practice. Do not make the daily target feel like a mandatory quota.

The plan is adaptive, not a fixed number of questions every day. The system should choose the most useful next activities from due reviews, observed weaknesses, course position, and interview priorities. If there is insufficient evidence to personalize a recommendation, use the next sensible course activity rather than pretending to know the learner's weakness. Keep the plan psychologically manageable: prioritize a small number of meaningful activities, communicate that 20–30 minutes is a helpful target rather than an obligation, and make it easy to pause, stop early, or continue with optional practice without guilt.

## 5. Proposed top-level information architecture

The product may use four top-level areas, inspired by the clear separation in structured language-learning products. These are proposed destinations, not a request to implement four new pages immediately.

| Area | Purpose | Current-stage contents |
|---|---|---|
| **Courses** | A guided curriculum that explains what to learn and in what order | A personalized path through interview foundations, behavioural interviews, ML/AI fundamentals, recommendation systems, ML system design, and the learner's own project deep dives |
| **Practice** | Short, repeatable exercises for specific skills | The learner's personalized question bank, quick listening questions, full spoken answers, repair, expression/sentence library, and spaced retests |
| **Mock Interview** | Measure performance in a more realistic interview flow | A complete session with interviewer-led questions and follow-ups; initially built from existing Part 1/Part 2/Part 3 designs |
| **Progress** | Show what has improved and what still needs work | Learning history, due retests, response time, recurring language issues, periodic assessment and trends |

The four areas must have distinct jobs:
- Courses answer: **What should I learn?**
- Practice answers: **What skill should I train now?**
- Mock Interview answers: **How do I perform in a realistic interview?**
- Progress answers: **Am I improving, and what is holding me back?**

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

The current simplified daily flow and its three entry options should remain intact while the learner validates them in real use. This proposal does not authorize replacing the current flow before that validation.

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

**Use a 0–100 scale where a score is meaningful.** Numeric scores make progress easier to see over time, which is important for this learner. Show separate scores for distinct dimensions (for example, listening comprehension, fluency, grammar, vocabulary, and answer quality) rather than relying only on one overall number. A combined summary score may be shown as a secondary indicator if its rubric is transparent and stable. Do not imply false precision: scores need consistent rubrics, comparable tasks, and trend context. Keep brief daily corrections actionable and limited to the highest-impact issue; use fuller score breakdowns in periodic assessments and mock-interview reports. Present feedback progressively so the learner can absorb and apply it rather than face a long list of shortcomings. Track response time and technical accuracy alongside scores, since they are not adequately represented by a language score alone.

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

## 11. Suggested sequence

1. Continue using the current simplified app and validate the daily flow, repair step, and question quality.
2. Use those observations to refine the current interview-practice experience.
3. Design and validate the weekly assessment.
4. Introduce the guided course structure around the content and skills already being practised.
5. Build a realistic mock-interview experience with follow-ups and a useful report.
6. Expand to workplace communication only when the interview stage is delivering clear value.

## 12. Decisions still to make before implementation

- Exact web navigation and whether the four proposed areas should be four persistent tabs or a smaller navigation structure.
- The exact visual treatment and data definitions for home-page status metrics; only trustworthy, useful indicators should be shown.
- The scoring rubric for each 0–100 dimension, how to keep scores comparable over time, and whether to include a secondary overall score.
- The first course/module hierarchy and the order of topics.
- How the learner's personal question bank is curated, updated, and connected to courses and practice sessions.
- How a course unit maps to existing question records and practice scheduling.
- Which assessment dimensions can be measured reliably with current Azure/OpenAI integrations.
- What the first end-to-end mock interview should include and how long it should take.

These decisions should be discussed and recorded before changing application code. The existing repository working agreement remains in force: update the relevant design document first, get the user's confirmation, then implement on a branch and open a PR for the user to merge.
