# Tender Scout baseline results

Run 2026-12-23T06-32-10 UTC · 33 live Find a Tender notices (23 IT, 10 other sectors) · 33 hand-labelled bid/consider/skip verdicts · "today" = per task (asOf).
Every call goes through the same gateway as the extension: streamed, validated against `TENDER_SCHEMA` plus cross-field rules, and retried once with the validation errors if it fails.

**Read this first.** Two models have complete runs: Gemini 3.5 Flash-Lite and DeepSeek V4.1 Flash (served by Fireworks, schema-constrained decoding). Gemini 3.8 Flash is partial (13/33): the free tier's 20-requests-a-day quota ran out on days of 503 overload errors, and its latency reflects free-tier throttling, not its normal speed. DeepSeek matched the hand label on 25 of 33 notices against 23 for Flash-Lite; all 8 of its misses lean towards bidding. It is about 4x slower than Flash-Lite (p50 6.1 s vs 1.7 s) and about 35% dearer per task. Its two first-try failures were replies cut off at the output-token limit; both retries came back valid.

| Model | Completed | Success | Valid JSON (final) | Valid JSON (1st try) | Fixed by retry | Field accuracy | Verdict accuracy (balanced) | TTFT p50 | Latency p50 / p95 | Cost per task |
|---|---|---|---|---|---|---|---|---|---|---|
| `gemini-3.8-flash` | 13/33 | 76.9% | 100% | 100% | 0/0 | 100% | 76.9% (78.6%) | 68759 ms | 70901 ms / 80575 ms | $0.00233 ($2.33 / 1k) |
| `gemini-3.5-flash-lite` | 33/33 | 63.6% | 100% | 97% | 1/1 | 98.4% | 69.7% (71.9%) | 771 ms | 1696 ms / 2009 ms | $0.00137 ($1.37 / 1k) |
| `accounts/fireworks/models/deepseek-v4p1-flash` | 33/33 | 69.7% | 100% | 93.9% | 2/2 | 98.9% | 75.8% (80.3%) | 3772 ms | 6119 ms / 23248 ms | $0.00185 ($1.85 / 1k) |

**Field accuracy by field**

| Model | Title | Buyer | Deadline | Value | Currency | CPV |
|---|---|---|---|---|---|---|
| `gemini-3.8-flash` | 100% | 100% | 100% | 100% | 100% | 100% |
| `gemini-3.5-flash-lite` | 97% | 97% | 97% | 100% | 100% | 100% |
| `accounts/fireworks/models/deepseek-v4p1-flash` | 97% | 97% | 100% | 100% | 100% | 100% |

**Definitions**
- **Completed**: calls that got an answer. Quota (429), server (5xx) and timeout failures are retried with backoff; any that still fail are excluded from every other column, because they say nothing about the model.
- **Success**: the final reply is valid AND every gold field present in the notice's OCDS data is extracted correctly AND (where labelled) the verdict matches the hand label.
- **Valid JSON**: parses and passes the JSON Schema and cross-field rules (final = after the one allowed retry).
- **Verdict accuracy**: share of hand labels matched; in brackets, balanced accuracy (mean recall over bid / consider / skip), which is the fairer number because most notices are skips.
- **Field accuracy**: title (≥80% token recall), buyer (≥70%), deadline (exact date), value (±0.5%), currency (exact), main CPV (listed). Gold = the buyer's own OCDS release, not model output.
- **Latency**: wall clock for the whole call including any retry; TTFT = first streamed token. **Cost** = list price × billed tokens (thinking included), see `src/core/gateway/pricing.js`.

Reproduce: `node bench/collect.mjs` (on a machine that can reach find-tender.service.gov.uk), label `bench/labels.json`, then `GEMINI_API_KEY=… node bench/run.mjs --models gemini-3.8-flash,gemini-3.5-flash-lite,accounts/fireworks/models/deepseek-v4p1-flash`. Raw per-task output: `bench/results/2026-12-23T06-32-10.json`.
