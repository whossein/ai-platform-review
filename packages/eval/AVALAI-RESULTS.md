# AvalAI pilot on 20 public review excerpts

Three repeats of team/v1 with a compact single reviewer outside the full multi-agent pipeline. Each AI merge pass reused its paired review. Only two positives have provisional machine consensus. Eight cases are uncertain. Unmatched outputs count as FP under these labels and need human review. Triples list the three runs in order. Latency pools 60 cases per row. Costs are estimates.

| Model | AI merge | TP | FP | FN | Duplicates | p95 ms | USD | USD/TP | Merge failures/calls |
|---|---|---|---|---|---|---:|---:|---:|---:|
| gpt-5.6-luna | off | 2, 2, 2 | 6, 9, 7 | 0, 0, 0 | 0, 0, 0 | 5739 | 0.0263922 | 0.0043987 | 0/0 |
| gpt-5-nano | off | 1, 0, 1 | 66, 72, 72 | 1, 2, 1 | 1, 0, 2 | 5336 | 0.0111672 | 0.0055836 | 0/0 |
| gpt-5.6-luna | on | 2, 2, 2 | 6, 9, 7 | 0, 0, 0 | 0, 0, 0 | 6994 | 0.0267228 | 0.0044538 | 0/2 |
| gpt-5-nano | on | 1, 0, 1 | 57, 64, 65 | 1, 2, 1 | 0, 0, 2 | 5385 | 0.0125786 | 0.0062893 | 28/44 |

Dataset SHA-256 `e9894a697e210c0b0be478b6f10ace59a0a06b1f4fd97d42646d27efd6f36131`.
The completed pairs used an estimated USD 0.0393014 counting each review once. Input/output prices per million tokens were USD 0.20/1.20 for Luna and 0.05/0.40 for Nano. Conservative reservations including interrupted attempts totaled USD 0.3565714 against USD 0.50 authorized. Actual billing was not verified.

Keep current defaults. Nano missed reference findings and many merge attempts fell back to the original results. Luna triggered too few merges for a decision. Have two human reviewers adjudicate the cases before rollout. Measurements predate the matcher change retaining supporting categories for merged findings.

For a separate paid reproduction, verify prices first, supply AVALAI_API_KEY through the environment and run
`node --import tsx scripts/eval-avalai.mjs --live packages/eval/datasets/team/v1/cases.json /path/to/new-results`.
The script reserves up to USD 0.50 per checkout using a persistent local ledger. Retain the ledger across retries. See [comparison instructions](COMPARISON.md).
