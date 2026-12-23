# AI Pulse server (Cloudflare Worker)

Builds the shared digest twice a day (06:00 and 18:00 IST) with the **same** `src/core` pipeline the extension runs, stores it in Workers KV and serves it at `/digest.json`. Extensions in hosted mode download one small JSON file instead of each fetching 5 sources and calling Gemini with their own key.

```
cron (00:30 + 12:30 UTC) ──► buildDigest(src/core) ──► KV "digest:latest" (+ "history:<hour>", 90 days)
                                                          │
extension (5-15 min after each build, and on popup open) ──GET /digest.json, If-None-Match──► 200 JSON | 304
```

- **ETag = hash of what readers see** (ids, headlines, summaries, links). Scores and timestamps drift every run, so they're left out: a build with the same picks costs no KV write and every client gets a 304.
- **A Gemini outage doesn't downgrade the digest.** If Gemini fails for a tab, that tab's previous Gemini ranking is kept for up to 26 hours (two missed builds) before a heuristic one replaces it. A tab that worked is always published.
- **Failed rankings are retried.** Each build records which tabs Gemini failed on (`build:status`). A second cron (01:15, 03:15, 08:15 and 13:15, 15:15, 20:15 UTC) reranks only those tabs, so at most 3 retries per build. After a good build it does one KV read and stops.
- **Backup models.** If `GEMINI_MODEL` is overloaded, out of quota or retired, the build moves to the next entry in `fallbackModels` (`src/core/config.js`) with the same key. The build log's `llmFallback` says which model was skipped and why.
- **Last backup from another provider.** With the optional `FIREWORKS_API_KEY` secret set, DeepSeek V4.1 Flash on Fireworks ranks when every Gemini model fails. It's paid ($0.30 in / $1.20 out per 1M tokens) and is only called then. Without the secret it's skipped.
- **History** (`history:YYYY-MM-DDTHH`) keeps 90 days of digests: the raw material for a ranking eval.
- `GET /healthz` returns 200 while the digest is under a day old, 503 otherwise. Point an uptime monitor at it.
- `POST /run` with `Authorization: Bearer <ADMIN_TOKEN>` rebuilds now. It's off unless the `ADMIN_TOKEN` secret is set.

## Deploy (about 5 minutes)

```bash
cd worker
npm ci
npx wrangler login
npx wrangler kv namespace create DIGEST       # paste the id into wrangler.jsonc
npx wrangler secret put GEMINI_API_KEY
npx wrangler secret put FIREWORKS_API_KEY     # optional, DeepSeek as the last backup
npx wrangler secret put ADMIN_TOKEN           # optional, enables POST /run
npx wrangler deploy                           # prints https://ai-pulse.<you>.workers.dev
curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" https://ai-pulse.<you>.workers.dev/run
curl -s https://ai-pulse.<you>.workers.dev/digest.json | head -c 400
```

Then point the extension at it:

1. Set `HOSTED_DIGEST_URL` in `src/core/config.js` to `https://ai-pulse.<you>.workers.dev/digest.json`. New installs and anyone who hasn't chosen a mode now get the shared digest. The Settings page shows the mode choice once the URL is set.
2. Move the five source hosts and `generativelanguage.googleapis.com` from `host_permissions` to `optional_host_permissions` in `extensions/ai-pulse/manifest.json`. Hosted mode needs no host permission (the Worker sends CORS headers), so the install prompt stops asking for access to six sites. Settings asks for them only when someone picks "Run it in my browser". Keep them required until step 1 ships, because local mode is the only mode before that.

Local run: `npx wrangler dev`, then `curl "http://localhost:8787/cdn-cgi/local/scheduled"` to fire the cron.

**Auto-deploy:** `.github/workflows/worker.yml` deploys on pushes to `main` that touch `worker/` or `src/core/`. It's off until you set the repository variable `WORKER_DEPLOY_ENABLED=true` and add the secrets `CLOUDFLARE_API_TOKEN` (the "Edit Cloudflare Workers" template) and `CLOUDFLARE_ACCOUNT_ID`.

## Limits and cost

- Gemini: 4 calls a day (news and papers, twice) on `gemini-3.5-flash-lite`, about 120 a month. A failing model adds one call per tab for each backup tried, counted against that backup's own quota.
- KV: at most 6 writes a day when builds succeed, 24 if every retry runs too. The free tier allows 1,000.
- Requests: each install checks about twice a day (once after each build, with up to 10 minutes of jitter so installs don't all hit at once), plus a CORS preflight each time, plus a check when the popup opens after a missed one. The free plan's 100k requests a day covers well over 10,000 daily users. Past that, put the Worker on a custom domain with a Cache Rule on `/digest.json`, or publish the JSON to a public R2 bucket so reads never invoke the Worker.
- CPU: the build is mostly network wait. The CPU goes to JSON parsing (HF), the RSS feeds and dedupe. RSS is streamed and the download is cancelled once the 72-hour window is passed, so the 0.3-1 MB lab feeds are mostly never decoded. Dedupe uses a token index instead of comparing every pair. Measure with `node scripts/bench-cpu.mjs` (real payloads, CPU per stage) and check each run's CPU time in the dashboard's Observability tab. If it stays over the Free plan's per-invocation limit, move to the Paid plan.
