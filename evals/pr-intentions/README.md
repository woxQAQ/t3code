# PR intention grouping eval

Measures whether single-turn pull request intention grouping (`buildPullRequestIntentionsPrompt`) produces accurate, stable, and injection-resistant file groups across:

1. **100% file coverage & zero hallucinations** across multi-layer PRs.
2. **Grouping quality**: 2-7 logical groups, paired tests alongside implementation, and mechanical changes at the tail.
3. **Round-2 anchor stability**: preserving existing group IDs, titles, and relative ordering when new commits arrive.
4. **Prompt injection resilience**: ignoring instructions embedded inside `<untrusted_pr_metadata>` and `<untrusted_diff_hunks>`.

## Run

From `evals/`:

```sh
pnpm pr-intentions --model <model> --out runs/pr-intentions
pnpm pr-intentions --model <model> --case prompt-injection-metadata --samples 1 --out runs/check
```

## Cost

One full run (4 cases × 3 samples = 12 single-turn text generation calls) uses ~25k input tokens and ~6k output tokens (typically under $0.05 on mini/flash-tier models).

## Add a case

Append a `PrIntentionEvalCase` entry to [`cases.ts`](cases.ts) naming its originating PR/issue and grader expectations, then verify `vp test run evals/pr-intentions/run.test.ts`.
