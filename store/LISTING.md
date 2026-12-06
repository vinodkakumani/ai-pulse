# Chrome Web Store listing: AI Pulse v1.0.0

**Name:** AI Pulse: Daily Top 5 AI News
**Category:** News & Weather (alternative: Productivity)
**Language:** English

**Short description (from manifest, ≤132 chars):**
A daily top-5 AI news digest from Hacker News, Hugging Face Daily Papers and AI lab blogs, ranked and summarised by Gemini.

**Detailed description:**
AI moves faster than any feed you can follow. AI Pulse gives you the 5 AI stories that matter, once every morning, right in your toolbar.

WHERE STORIES COME FROM
• Hacker News (Y Combinator): what builders are voting on
• Hugging Face Daily Papers: research the community is upvoting
• OpenAI, Google DeepMind and Google AI blogs: launches straight from the labs

HOW IT PICKS THE TOP 5
• Every story is scored against its own source, so HN points and paper upvotes are compared fairly, with an 18-hour freshness decay
• The same story showing up on several sites is merged and ranked higher
• With a free Gemini API key (optional), Gemini picks the final 5 and writes a one-line summary and "why it matters" for each
• No key? You still get a ranked top 5

PRIVATE BY DESIGN
• No account, no tracking, no analytics
• Doesn't read the pages you visit
• Your settings, optional key and digest stay in your browser's local storage

Open source (MIT): https://github.com/vinodkakumani/ai-pulse
Demo: https://youtu.be/Q5wj4nDz-Os

**Single purpose:**
Show a once-a-day digest of the top 5 AI news stories, gathered from public news sources and ranked by relevance.

**Permission justifications:**
- storage: Saves the user's settings (optional Gemini API key, model, refresh time) and the latest digest locally so the popup opens instantly.
- alarms: Schedules the once-a-day digest refresh at the user's chosen time.
- Host permission hn.algolia.com: Reads public Hacker News stories through the Algolia HN API.
- Host permission huggingface.co: Reads the public Hugging Face Daily Papers list.
- Host permissions openai.com, deepmind.google, blog.google: Read the public RSS feeds of these AI lab blogs.
- Host permission generativelanguage.googleapis.com: Only when the user adds their own Gemini key, sends story titles and snippets to Google's Gemini API to rank and summarise them.

**Remote code:** No. All JavaScript ships in the package; network responses are only parsed as data (JSON/RSS).

**Data usage (Privacy tab):**
- Data collected: Authentication information → the user's own Gemini API key, stored locally only and sent only to Google's Gemini API at the user's request. Nothing else.
- Certify: not sold to third parties; not used for unrelated purposes; not used for creditworthiness/lending.

**Privacy policy URL:** https://github.com/vinodkakumani/ai-pulse/blob/main/PRIVACY.md

**Assets:** icons/icon128.png · store/screenshot-1-popup.png · store/screenshot-2-settings.png · store/screenshot-3-ranking.png (1280×800) · store/promo-small-440x280.png
