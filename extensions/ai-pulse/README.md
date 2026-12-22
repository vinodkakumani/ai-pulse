# AI Pulse

The daily top-5 AI news extension, [live on the Chrome Web Store](https://chromewebstore.google.com/detail/ikedoihindggfklcpipcjfghhbfdnonf). What it does, how it ranks and how it's released are in the [main README](../../README.md).

```bash
npm run zip     # from the repo root: copies src/core into extensions/ai-pulse/src/core and builds dist/ai-pulse-v<version>.zip
# chrome://extensions → Developer mode → Load unpacked → extensions/ai-pulse
```

- `manifest.json`, `icons/`, `src/`: everything that ships. The zip holds only these, with `manifest.json` at its root.
- `src/core/` is a generated, gitignored copy of the repo's [`src/core/`](../../src/core/). Edit the original and re-run `npm run zip`.
- `store/`: Chrome Web Store listing text and images. Not shipped.
