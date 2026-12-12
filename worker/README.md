# AI Pulse server (Cloudflare Worker)

Builds the shared digest once an hour with the **same** `src/core` pipeline the extension runs, stores it in Workers KV and serves it at `/digest.json`. Extensions in hosted mode download one small JSON file instead of each fetching 5 sources and calling Gemini with their own key.

```
cron (hourly, :05 UTC) ──► buildDigest(src/core) ──► KV "digest:latest" (+ "history:<hour>", 90 days)
                                                          │
extension (every 60 min, and when the popup opens) ──GET /digest.json, If-None-Match──► 200 JSON | 304
```

- **ETag = hash of what readers see** (ids, headlines, summaries, links). Scores and timestamps drift every run, so they're left out: an hour with the same picks costs no KV write and every client gets a 304.
- **A Gemini outage doesn't downgrade the digest.** If Gemini fails, the previous Gemini-ranked digest is kept for up to 12 hours before a heuristic one replaces it.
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
npx wrangler secret put ADMIN_TOKEN           # optional, enables POST /run
npx wrangler deploy                           # prints https://ai-pulse.<you>.workers.dev
curl -X POST -H "Authorization: Bearer $ADMIN_TOKEN" https://ai-pulse.<you>.workers.dev/run
curl -s https://ai-pulse.<you>.workers.dev/digest.json | head -c 400
```

Then point the extension at it:

1. Set `HOSTED_DIGEST_URL` in `src/core/config.js` to `https://ai-pulse.<you>.workers.dev/digest.json`. New installs and anyone who hasn't chosen a mode now get the shared digest. The Settings page shows the mode choice once the URL is set.
2. Move the five source hosts and `generativelanguage.googleapis.com` from `host_permissions` to `optional_host_permissions` in `manifest.json`. Hosted mode needs no host permission (the Worker sends CORS headers), so the install prompt stops asking for access to six sites. Settings asks for them only when someone picks "Run it in my browser". Keep them required until step 1 ships, because local mode is the only mode before that.

Local run: `npx wrangler dev`, then `curl "http://localhost:8787/cdn-cgi/local/scheduled"` to fire the cron.

**Auto-deploy:** `.github/workflows/worker.yml` deploys on pushes to `main` that touch `worker/` or `src/core/`. It's off until you set the repository variable `WORKER_DEPLOY_ENABLED=true` and add the secrets `CLOUDFLARE_API_TOKEN` (the "Edit Cloudflare Workers" template) and `CLOUDFLARE_ACCOUNT_ID`.

## Limits and cost

- Gemini: 2 calls an hour (news and papers) on `gemini-3.8-flash`, about 1,500 a month.
- KV: at most 48 writes a day, and fewer when picks don't change. The free tier allows 1,000.
- Requests: each install makes about 24 polls a day, plus CORS preflights (Chrome caches those for 2 hours). The free plan's 100k requests a day covers roughly 2,000 daily users. Past that, put the Worker on a custom domain with a Cache Rule on `/digest.json`, or publish the JSON to a public R2 bucket so reads never invoke the Worker.
- CPU: the pipeline is mostly network wait, but HN JSON and the RSS regexes do use CPU. Check the first runs' CPU time in the dashboard's Observability tab. If it's near the Free plan's per-invocation limit, move to the Paid plan.
