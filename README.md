# AI Pulse

**The 5 AI stories that matter, every morning, in Chrome.**

AI Pulse reads Hacker News (Y Combinator), Hugging Face Daily Papers and the OpenAI, Google DeepMind and Google AI blogs, then picks the top 5 AI stories of the day. A separate **Papers** tab shows the top 5 research papers: Hugging Face's community-upvoted arXiv papers plus arXiv papers trending on Hacker News, merged by arXiv ID. With a free Gemini key, each story also gets a one-line summary and a "why it matters" line.

▶️ **85-second demo (v1.1):** https://youtu.be/ew8kAwrHBVI ([MP4 in this repo](docs/demo/ai-pulse-1.1-demo.mp4))

![AI Pulse popup](extensions/ai-pulse/store/screenshot-1-popup.png)

## Week 2: Tender Scout (streaming + validated JSON + two-model benchmark)

This repo also holds a second extension, **[Tender Scout](extensions/tender-scout/)**: open a UK tender notice, click Analyse, and a side panel streams a bid / consider / skip brief from Gemini (Claude Haiku is wired in too).

| Requirement | Where it is |
| --- | --- |
| Streams the reply | `src/core/gateway/providers.js` (Gemini `streamGenerateContent?alt=sse`, Anthropic Messages SSE) → `sse.js`; fields render as they arrive via `partial-json.js` |
| JSON that follows a schema | `TENDER_SCHEMA` in `src/core/tender/index.js`, sent as `responseJsonSchema` (`output_config.format` for Claude) |
| Validates every reply | `src/core/gateway/schema.js` (zero-dependency JSON Schema validator) + business rules in `tenderSemantics()` |
| One retry that includes the error | `generateStructured()` in `src/core/gateway/index.js` resends the bad reply plus the exact error list, once |
| Two-model results table | **[bench/RESULTS.md](bench/RESULTS.md)**: success, valid JSON, latency and cost for DeepSeek V4.1 Flash vs Gemini 3.5 Flash-Lite (complete) and Gemini 3.8 Flash (partial) on 33 real notices |
| Tests | `npm test` (node:test, no dependencies) and `npm run e2e:scout` (real Chromium); both run in CI, listed below |

<!-- results:start -->
**Results (33 real UK notices; full table, definitions and caveats in [bench/RESULTS.md](bench/RESULTS.md))**

| Model | Completed | Success | Valid JSON (final) | Valid JSON (1st try) | Fixed by retry | Field accuracy | Verdict accuracy (balanced) | TTFT p50 | Latency p50 / p95 | Cost per task |
|---|---|---|---|---|---|---|---|---|---|---|
| `gemini-3.8-flash` | 13/33 | 76.9% | 100% | 100% | 0/0 | 100% | 76.9% (78.6%) | 68759 ms | 70901 ms / 80575 ms | $0.00233 ($2.33 / 1k) |
| `gemini-3.5-flash-lite` | 33/33 | 63.6% | 100% | 97% | 1/1 | 98.4% | 69.7% (71.9%) | 771 ms | 1696 ms / 2009 ms | $0.00137 ($1.37 / 1k) |
| `accounts/fireworks/models/deepseek-v4p1-flash` | 33/33 | 69.7% | 100% | 93.9% | 2/2 | 98.9% | 75.8% (80.3%) | 3772 ms | 6119 ms / 23248 ms | $0.00185 ($1.85 / 1k) |

Two models have complete runs: Gemini 3.5 Flash-Lite and DeepSeek V4.1 Flash (served by Fireworks, schema-constrained decoding). Gemini 3.8 Flash is partial (13/33): the free tier's 20-requests-a-day quota ran out on days of 503 overload errors, and its latency reflects free-tier throttling, not its normal speed. DeepSeek matched the hand label on 25 of 33 notices against 23 for Flash-Lite; all 8 of its misses lean towards bidding. It is about 4x slower than Flash-Lite (p50 6.1 s vs 1.7 s) and about 35% dearer per task. Its two first-try failures were replies cut off at the output-token limit; both retries came back valid.
<!-- results:end -->

**Tests for week 2**
- [`tests/tender-scout.test.js`](tests/tender-scout.test.js): replays two **real recorded Gemini streams** through the gateway. One is valid on the first try; in the other the model returned a 247-character title against a 200-character limit, the validator caught it, and the single retry, carrying that error, came back valid. It also tests every business rule, quota handling (per-minute vs per-day 429s), prompt truncation and cost.
- [`tests/gateway.test.js`](tests/gateway.test.js): the validator, the wire-schema transform, the partial JSON parser, Gemini and Claude streaming, exactly one retry, HTTP errors.
- [`tests/bench.test.js`](tests/bench.test.js): the benchmark scorer (field matching, balanced verdict accuracy, infra failures left out of quality metrics) and the notice renderer.
- [`scripts/e2e-scout.mjs`](scripts/e2e-scout.mjs): loads the unpacked extension in Chromium, clicks Analyse, streams a deliberately invalid first reply, and checks the panel shows the retry and then the valid brief.

## Install

**[Add to Chrome from the Chrome Web Store](https://chromewebstore.google.com/detail/ikedoihindggfklcpipcjfghhbfdnonf)**, then pin AI Pulse to your toolbar and click it.

There's nothing to set up: the extension downloads a shared digest that's ranked and summarised by Gemini twice a day (6 AM and 6 PM IST). No account, no API key and no site access. If you'd rather run everything in your own browser, open **Settings**, choose **Run it in my browser** and optionally paste a free Gemini API key from [aistudio.google.com/apikey](https://aistudio.google.com/apikey). Without a key, local mode still gives you a top 5 ranked by votes and freshness, but no summaries.

**Install manually (unpacked)** (to load it from a clone instead, see [Develop](#develop)):
1. Download the `ai-pulse-vX.Y.Z.zip` file from the [latest release](https://github.com/vinodkakumani/ai-pulse/releases/latest) and unzip it.
2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and select the unzipped folder.

## Architecture

```
            ┌──────────── Cloudflare Worker (worker/) ────────────┐
 00:30/12:30 UTC ─►│ src/core pipeline ─► KV digest:latest (+90d history) │──► GET /digest.json (ETag, CORS)
            └──────────────────────────────────────────────────────┘                │
                                                                                     ▼
 extension, hosted mode (default): check after each build + on popup open, If-None-Match ─► 200 JSON | 304
 extension, local mode: the same src/core pipeline in the service worker, with your own key
```

Two builds a day serve every user, so nobody needs a key, the stronger model is affordable, and history accumulates for evals. Local mode stays for people who want no server in the loop. The server side is documented in [worker/README.md](worker/README.md).

Refreshes that fail (for example, offline right after the laptop wakes) retry after 1, 5, 15 and then 60 minutes. Local mode's daily run is a one-shot alarm re-armed for the next local run hour, so it stays at 8:00 across DST changes.

## How it ranks

```
 HN · HF Papers · OpenAI · DeepMind · Google AI      (fetched in parallel; one source down ≠ digest down)
        │
        ▼
 score = source weight × (0.35 + percentile within its own source) × 2^(−age / 18h)
        │
        ▼
 dedupe: same URL or near-identical title → merge, +15% per extra source
        │
        ▼
 Gemini picks 5 of the top 25 (structured JSON; invented IDs are dropped)
        └─ if that model is overloaded or out of quota → backup Gemini models, same key
        └─ if they all fail → heuristic top 5, max 2 per source
```

- **Papers** are ranked separately with a 48-hour half-life and their own Gemini "research editor" prompt. A paper that's both upvoted on Hugging Face and discussed on HN counts once, ranks higher and links to both. Links go to the arXiv abstract page.
- Hosted mode checks for a new digest a few minutes after each server build, and when you open the popup if a check was missed. Local mode refreshes once a day at the time you choose (default 8 AM). Either way, a computer that was asleep catches up when it wakes, and the toolbar badge shows when a new digest is ready.
- **Privacy:** no tracking, no reading of the pages you visit, and nothing leaves your browser except the requests listed in [PRIVACY.md](PRIVACY.md).

## Develop

| Path | What it is |
| --- | --- |
| [`extensions/ai-pulse/`](extensions/ai-pulse/) | The AI Pulse extension: manifest, icons, service worker, popup, settings and store listing assets |
| [`extensions/tender-scout/`](extensions/tender-scout/) | The Tender Scout extension |
| `src/core/` | Shared code: digest pipeline, LLM gateway and tender rules. Used by both extensions, the Worker and the benchmark |
| [`worker/`](worker/) | The Cloudflare Worker that builds the shared digest |
| `bench/`, `tests/`, `scripts/` | Benchmark, tests, and build, release and demo scripts |

To load AI Pulse from a clone, run `npm run zip` once, then choose **Load unpacked** and select `extensions/ai-pulse`. Chrome can't import files from outside an extension's folder, so the build copies `src/core/` into it (gitignored). Always edit `src/core/`, never the copy, and re-run `npm run zip` afterwards.

```bash
npm test                           # node:test, no dependencies (extension, pipeline and Worker)
GEMINI_API_KEY=... npm run digest  # run the real pipeline in a terminal
npm run zip                        # copy the shared core into extensions/ai-pulse and build the store package
node scripts/demo-video/record.mjs # re-record the demo video from the live digest (needs Playwright + ffmpeg;
                                   #   voiceover: see scripts/demo-video/narrate.py)
```

Plain ES modules with no bundler and no dependencies. `src/core/` never calls `chrome.*` or the DOM, so the same ranking code runs in the extension, in Node and in a server cron job.

## Releasing

Releases are automated with [release-please](https://github.com/googleapis/release-please-action) and GitHub Actions.

1. Commit to `main` using [Conventional Commits](https://www.conventionalcommits.org): `fix: …` gives a patch bump, `feat: …` a minor bump, and `feat!: …` or a `BREAKING CHANGE:` footer a major bump. `docs:`, `ci:`, `chore:` and `test:` don't trigger a release. Neither do commits that only touch Tender Scout, the benchmark or tests (`exclude-paths` in `release-please-config.json`), because none of that ships in AI Pulse. Keep Tender Scout changes in their own commits so they stay out of AI Pulse's changelog.
2. release-please keeps one open **release PR**. It bumps `extensions/ai-pulse/manifest.json` and `package.json` and updates `CHANGELOG.md`.
3. When `main` is stable, **merge the release PR**. The workflow then:
   - tags `vX.Y.Z` and creates the GitHub Release
   - runs the tests, builds `ai-pulse-vX.Y.Z.zip` (failing if the versions don't match) and attaches it with a SHA-256 checksum
   - uploads that exact zip to the Chrome Web Store and submits it for review, if `CWS_ENABLED=true`

CI (`.github/workflows/ci.yml`) runs the tests, lints the workflows, flags new permissions and builds the zip on every PR and every push to `main`.

Store uploads happen **only** when a release PR is merged, never per push: each upload is a store review. Batch features into one release PR and merge it when you want users to get them. Content refreshes (the daily digest) don't need a store release.

**Chrome Web Store setup, rollout, rollback:** see [docs/chrome-web-store.md](docs/chrome-web-store.md). Auth is keyless (GitHub OIDC → Workload Identity Federation → service account), with an OAuth refresh-token fallback.

## Roadmap

- **v1.1:** the shared digest server ([worker/](worker/)), so nobody needs their own API key. Next: a web page and an RSS feed from the same Worker, and a ranking eval over the stored history.
- More sources. Suggestions welcome in [issues](https://github.com/vinodkakumani/ai-pulse/issues).

Built for the EAG4 course. MIT licensed.
