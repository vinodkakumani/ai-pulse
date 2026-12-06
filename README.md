# AI Pulse

**The 5 AI stories that matter, every morning, in Chrome.**

AI Pulse reads Hacker News (Y Combinator), Hugging Face Daily Papers and the OpenAI, Google DeepMind and Google AI blogs, then picks the top 5 AI stories of the day. With a free Gemini key, each story also gets a one-line summary and a "why it matters" line.

▶️ **2-minute demo:** https://youtu.be/Q5wj4nDz-Os

![AI Pulse popup](store/screenshot-1-popup.png)

## Install

**Chrome Web Store:** _in review; the link goes here once it's approved._

**Install manually now (takes 1 minute):**
1. Download `ai-pulse-v1.0.0.zip` from the [latest release](https://github.com/vinodkakumani/ai-pulse/releases/latest) and unzip it.
2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and select the unzipped folder.
4. Pin AI Pulse to your toolbar and click it.

**Optional, recommended:** open the extension's **Settings** and paste a free Gemini API key from [aistudio.google.com/apikey](https://aistudio.google.com/apikey). Without a key you still get a top 5, ranked by votes and freshness, but no summaries.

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
        └─ if Gemini fails → heuristic top 5, max 2 per source
```

- It refreshes once a day at the time you choose (default 8 AM). If your computer is asleep then, it catches up when it wakes. The toolbar badge shows when a new digest is ready.
- **Privacy:** no tracking, no reading of the pages you visit, and nothing leaves your browser except the requests listed in [PRIVACY.md](PRIVACY.md).

## Develop

```bash
npm test                           # 16 tests, node:test, no dependencies
GEMINI_API_KEY=... npm run digest  # run the real pipeline in a terminal
npm run zip                        # build the store package
```

Plain ES modules with no build step and no dependencies. `src/core/` never calls `chrome.*` or the DOM, so the same ranking code runs in the extension, in Node and in a server cron job.

## Roadmap

- **v1.1:** a shared daily digest built on a server, so nobody needs their own API key. It will also be available as a web page and an RSS feed.
- More sources. Suggestions welcome in [issues](https://github.com/vinodkakumani/ai-pulse/issues).

Built for the EAG4 course. MIT licensed.
