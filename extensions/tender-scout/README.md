# Tender Scout — bid/no-bid copilot (EAG V4 week 2)

Open a tender notice (e.g. on Find a Tender), click the icon, and a side panel streams a bid brief:
verdict (bid / consider / skip) with a 0-100 fit score and rationale, buyer, value, deadline, CPV,
pass/fail requirements and risks, judged against your company profile (Settings).

Every reply is validated against `TENDER_SCHEMA` (src/core/tender) plus cross-field rules. If it fails,
the errors are sent back to the model for exactly one retry. The panel shows valid / fixed on retry /
failed, TTFT, latency, tokens and cost.

## Run it
```bash
npm run scout                    # copies the shared core into extensions/tender-scout/core and zips dist/
# chrome://extensions → Developer mode → Load unpacked → extensions/tender-scout
npm run e2e:scout                # real Chromium + mocked Gemini: stream, invalid reply, retry, valid render
```

## Architecture
- `src/core/gateway` — provider-neutral LLM gateway (Gemini + Claude streaming over SSE, JSON Schema
  validation, one retry with errors, cost). Shared with AI Pulse; no chrome.* or DOM, so it runs in
  extensions, Node and Workers. Planned home: `packages/llm-gateway` in the suite monorepo.
- `src/core/tender` — schema, cross-field rules and prompt. Planned home: `packages/schemas`.
- `extensions/tender-scout` — MV3 side panel. The model call runs in the panel page (no message
  passing), and the page text is read with `chrome.scripting` under `activeTab`.
- `bench/` — baseline task set (live Find a Tender notices, gold from their OCDS data), scorer, results.
