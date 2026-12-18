# Dicta question bank

The first-stage question bank is personal and interview-focused. It is organized by two independent dimensions, not by Part 1 / Part 2 alone.

## Topics

- `Behavioural`
- `Recommendation Systems`
- `ML System Design`
- `ML/AI Fundamentals`
- `Project Deep Dive`

## Practice types

- `Part 1 Quick Questions`: short questions answered in one or two sentences.
- `Part 2 Full Answer`: a sustained interview answer, normally one to two minutes.

A topic can have either or both practice types when the material makes sense. An empty combination means the question bank does not yet contain reviewed questions for it; do not invent placeholder questions just to fill the grid.

## Content metadata

Part 1 groups are stored in `builtin/quick.md`. Their headings are mapped to the five canonical topics by `questions._quick_topic`; each group must continue to contain four questions because the current quick-question session is a four-question unit.

Part 2 behavioural questions are stored in `builtin/behavioural.md` and are tagged `Behavioural`.

Optional system-design and personal project questions are stored in the private `QUESTIONS_FILE`. Each entry may specify its topic explicitly:

```markdown
## q-rank-01
- 主题：Recommendation Systems
- 问题：How would you design the ranking stage of a video feed?
- 要点：
  1. Define the ranking objective and constraints.
  2. Describe candidate features and model choices.
  3. Explain evaluation and online experimentation.
```

Allowed values for `主题` must match one of the five canonical topic names exactly. If omitted, a Part 2 design question defaults to `ML System Design`. Slide cards currently map to `Recommendation Systems`.

Do not add personal stories or claim experience in repository question content. The learner supplies their own examples while answering.
