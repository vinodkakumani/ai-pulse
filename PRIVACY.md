# AI Pulse: Privacy Policy

_Last updated: 6 December 2026_

AI Pulse is a Chrome extension that shows a daily top-5 digest of AI news. This policy explains what it does with data. Short version: **it collects nothing about you, and everything it stores stays in your browser.**

## What the extension stores

Everything is stored in `chrome.storage.local`, on your device only. It is never synced and never sent to the developer.

- **Settings:** where the digest comes from (shared or local), your optional Gemini API key, the model name and your preferred refresh time.
- **The latest digest:** the 5 stories it picked, plus when they were fetched.

Removing the extension deletes all of it.

## Network requests

**Shared digest (default once the server is live):** about twice a day, and sometimes when you open the popup, the extension downloads one file, `digest.json`, from the AI Pulse server (a Cloudflare Worker run by the developer). The request carries no cookies, identifiers or settings. It's a plain download. Like any web server, Cloudflare sees your IP address in order to deliver the file. The AI Pulse server does not log these requests: per-request logging is turned off, and its logs hold only the results of its own scheduled builds.

**Run it in my browser (local mode):** once a day, and whenever you press refresh, the extension makes requests to:

| Host | Why |
|---|---|
| `hn.algolia.com` | Read public Hacker News stories |
| `huggingface.co` | Read public Hugging Face Daily Papers |
| `openai.com`, `deepmind.google`, `blog.google` | Read public blog RSS feeds |
| `generativelanguage.googleapis.com` | **Only if you add a Gemini key:** send story titles and short snippets, with your key, to Google's Gemini API to rank and summarise them |

None of these requests include personal information, browsing history or page content from the sites you visit. If you use a Gemini key, Google's [Gemini API terms](https://ai.google.dev/gemini-api/terms) apply to those requests.

## What the extension does not do

- No analytics, tracking or telemetry.
- No reading of the web pages you visit (it has no content scripts and no `tabs` permission).
- No selling or sharing of data. The developer's server only serves the shared digest file and never receives your settings, key or browsing data.

## Contact

Questions or concerns: open an issue at https://github.com/vinodkakumani/ai-pulse/issues
