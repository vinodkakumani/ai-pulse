# Chrome Web Store listing: AI Pulse v1.1.0

**Name:** AI Pulse: Daily Top 5 AI News
**Category:** News & Weather (alternative: Productivity)
**Language:** English

**Short description (from manifest, ≤132 chars):**
A daily top-5 AI news digest from Hacker News, Hugging Face Daily Papers and AI lab blogs, ranked and summarised by Gemini.

**Detailed description:**
AI moves faster than any feed you can follow. AI Pulse gives you the 5 AI stories and 5 research papers that matter, refreshed twice a day, right in your toolbar. No account and no API key needed.

WHERE STORIES COME FROM
• Hacker News (Y Combinator): what builders are voting on
• Hugging Face Daily Papers: research the community is upvoting
• OpenAI, Google DeepMind and Google AI blogs: launches straight from the labs

HOW IT PICKS THE TOP 5
• Every story is scored against its own source, so HN points and paper upvotes are compared fairly, with a freshness decay
• The same story showing up on several sites is merged and ranked higher
• Gemini picks the final 5 and writes a one-line summary and "why it matters" for each
• A separate Papers tab gives the top 5 research papers the same way

HOW IT WORKS
• By default, the AI Pulse server builds one shared digest at 6 AM and 6 PM IST, and the extension downloads that one small file. Nothing about you is sent.
• Prefer no server? Switch Settings to "Run it in my browser". The extension then fetches the sources itself and can use your own free Gemini key. Chrome asks for access to those sites only if you choose this.

PRIVATE BY DESIGN
• No account, no tracking, no analytics
• Doesn't read the pages you visit
• Your settings and digest stay in your browser's local storage

Open source (MIT): https://github.com/vinodkakumani/ai-pulse
Demo: https://youtu.be/ew8kAwrHBVI

**Single purpose:**
Show a twice-daily digest of the top 5 AI news stories and top 5 AI research papers, gathered from public sources and ranked by relevance.

**Permission justifications:**
- storage: Saves the user's settings (digest source, optional Gemini API key, model, refresh time) and the latest digest locally so the popup opens instantly.
- alarms: Schedules the digest check shortly after each server build (or the once-a-day refresh in local mode), plus retries after a failed refresh.
- Optional host permissions (requested only when the user turns on "Run it in my browser" in Settings; not granted at install):
  - hn.algolia.com: Reads public Hacker News stories through the Algolia HN API.
  - huggingface.co: Reads the public Hugging Face Daily Papers list.
  - openai.com, deepmind.google, blog.google: Read the public RSS feeds of these AI lab blogs.
  - generativelanguage.googleapis.com: Only when the user adds their own Gemini key, sends story titles and snippets to Google's Gemini API to rank and summarise them.
- The default shared digest is downloaded from ai-pulse.ai-pulse-worker.workers.dev, which allows cross-origin requests, so it needs no host permission.

**Remote code:** No. All JavaScript ships in the package; network responses are only parsed as data (JSON/RSS).

**Data usage (Privacy tab):**
- Data collected: Authentication information → the user's own Gemini API key, only in local mode, stored locally and sent only to Google's Gemini API. Nothing else. The shared-digest download carries no cookies, identifiers or settings.
- Certify: not sold to third parties; not used for unrelated purposes; not used for creditworthiness/lending.

**Privacy policy URL:** https://github.com/vinodkakumani/ai-pulse/blob/main/PRIVACY.md

**Promo video (Store listing → Global promo video):** https://youtu.be/ew8kAwrHBVI

**Assets** (in `extensions/ai-pulse/`): icons/icon128.png · store/screenshot-1-popup.png · store/screenshot-2-settings.png · store/screenshot-3-ranking.png (1280×800) · store/promo-small-440x280.png
