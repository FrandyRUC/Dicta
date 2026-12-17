# Quick questions (Part 1)

Part 1 (docs/UNITS.md, section 38): short interview questions answered in one or two
sentences. One "##" heading per topic; the topic's four questions are practised as one
group. General content only, no personal information. One question per line: the id,
then the question.

## Recommendation basics

- qq-01 What's the main job of a ranking model in a recommender system?
- qq-02 Why do most recommender systems split retrieval and ranking into separate stages?
- qq-03 How is CTR different from CVR?
- qq-04 How would you handle cold start for a brand-new user?

## Ranking models

- qq-05 What does a multi-task model give you that separate models don't?
- qq-06 What problem does a multi-gate mixture-of-experts model solve?
- qq-07 Why would you use attention over a user's past behaviour?
- qq-08 How do you combine several predicted scores into one ranking score?

## Evaluation

- qq-09 Why can offline AUC go up while online metrics stay flat?
- qq-10 What metric would you use to evaluate a ranked list, and why?
- qq-11 What decides how long you run an A/B test?
- qq-12 What's position bias, and why does it matter for training data?

## Training and data

- qq-13 What is data leakage? Can you give a quick example?
- qq-14 How do you choose negative samples for a click model?
- qq-15 Why would you train on streaming data instead of daily batches?
- qq-16 What would you check first if the training loss suddenly spikes?

## Serving and monitoring

- qq-17 What does training-serving skew mean?
- qq-18 How would you keep a ranking service within a tight latency budget?
- qq-19 What would you monitor right after deploying a new model?
- qq-20 How do you roll back safely if a new model hurts the metrics?

## Machine learning fundamentals

- qq-21 How would you explain overfitting to a product manager?
- qq-22 What's the difference between precision and recall?
- qq-23 When would you choose a simple model over a deep one?
- qq-24 How do embeddings help with sparse ID features?

## LLMs and retrieval-augmented generation

- qq-25 What problem does retrieval-augmented generation solve?
- qq-26 How would you evaluate a RAG system?
- qq-27 When would you fine-tune a model instead of just prompting it?
- qq-28 How would you reduce hallucinations in an LLM product?

## AI agents

- qq-29 What makes an AI agent different from a single LLM call?
- qq-30 How do you stop an agent from getting stuck in a loop?
- qq-31 When is a fixed workflow better than an agent?
- qq-32 What are the main risks of letting an agent call tools?
