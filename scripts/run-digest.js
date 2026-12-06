// Run the exact extension pipeline from the terminal: `GEMINI_API_KEY=... npm run digest`
// This is also the seed of the multi-user version: put it on a daily cron and publish the JSON.
import { buildDigest } from '../src/core/pipeline.js';

const digest = await buildDigest({
  cfg: {
    geminiApiKey: process.env.GEMINI_API_KEY ?? '',
    ...(process.env.GEMINI_MODEL && { geminiModel: process.env.GEMINI_MODEL }),
  },
});

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(digest, null, 2));
} else {
  console.log(`\nAI Pulse — ${new Date(digest.generatedAt).toDateString()}  (ranked by ${digest.rankedBy}, ${digest.stats.unique} stories, ${digest.stats.ms} ms)\n`);
  digest.items.forEach((it, i) => {
    console.log(`${i + 1}. [${it.category ?? it.source}] ${it.headline}`);
    if (it.summary) console.log(`   ${it.summary}`);
    console.log(`   ${it.url}\n`);
  });
  if (digest.papers?.length) {
    console.log('Papers\n');
    digest.papers.forEach((it, i) => {
      console.log(`${i + 1}. [${it.category ?? 'paper'}] ${it.headline}`);
      if (it.summary) console.log(`   ${it.summary}`);
      console.log(`   ${it.url}\n`);
    });
  }
  for (const [k, s] of Object.entries(digest.sourceStatus)) if (!s.ok) console.warn(`! ${k}: ${s.error}`);
  if (digest.llmError) console.warn(`! gemini: ${digest.llmError}`);
}
