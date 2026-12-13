// The tender notice page used in the Tender Scout demo: the notice's published OCDS data
// (Find a Tender, Open Government Licence v3.0) rendered as a plain page. Styling is inline-only,
// so the page's innerText (what the extension reads) is exactly `text`, the same text that
// capture-streams.mjs sent to the model.
import { releaseToText } from '../../bench/ocds-text.js';

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const LABELS = /^(Description|Buyer|Procedure|Common procurement vocabulary \(CPV\)|Place of performance|Lots|Lot \d+|Tender submission deadline|Submission address|Value|Contract term.*|Conditions.*|Award criteria.*|Notice identifier.*|Procurement identifier.*|Published.*)$/;

export function noticePage(task) {
  const id = task.id ?? task.release?.id;
  const text = releaseToText(task.release).replace(/^#+ /gm, '');
  const title = task.gold?.title ?? text.split('\n').find((l) => l.length > 20);
  const body = text.split('\n').map((line) => {
    if (line === title) return `<span class="t">${esc(line)}</span>`;
    if (LABELS.test(line)) return `<b>${esc(line)}</b>`;
    return esc(line);
  }).join('\n');
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>
  body { margin: 0; background: #fff; color: #1d1b18; font: 19px/1.55 Inter, system-ui, sans-serif; }
  .bar { padding: 18px 44px; border-bottom: 1px solid #e6e1d8; color: #6b655c; font-size: 15px; letter-spacing: .02em; }
  main { padding: 28px 44px 60px; white-space: pre-wrap; max-width: 980px; }
  .t { font-size: 34px; line-height: 1.2; font-weight: 720; letter-spacing: -.01em; color: #111; }
  b { font-weight: 650; color: #111; }
</style></head><body>
<div class="bar">UK public procurement notice · data from Find a Tender (OCDS, Open Government Licence v3.0)</div>
<main>${body}</main></body></html>`;
  return { url: `https://notice.example/Notice/${id}`, title, text, html };
}
