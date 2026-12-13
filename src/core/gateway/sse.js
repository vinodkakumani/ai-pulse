// Server-Sent Events reader over a fetch Response body. Works in Chrome service workers, Node 20+ and Workers.

export async function* readSSE(res) {
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += value;
      let idx;
      while ((idx = buf.search(/\r?\n\r?\n/)) >= 0) {
        const raw = buf.slice(0, idx);
        buf = buf.slice(idx + (buf[idx] === '\r' ? 4 : 2));
        const ev = parseEvent(raw);
        if (ev) yield ev;
      }
    }
    const tail = parseEvent(buf);
    if (tail) yield tail;
  } finally {
    reader.releaseLock();
  }
}

function parseEvent(raw) {
  let event = 'message';
  const data = [];
  for (const line of raw.split(/\r?\n/)) {
    if (line.startsWith('data:')) data.push(line.slice(line[5] === ' ' ? 6 : 5));
    else if (line.startsWith('event:')) event = line.slice(6).trim();
  }
  if (!data.length) return null;
  const text = data.join('\n');
  if (text === '[DONE]') return null;
  return { event, data: JSON.parse(text) };
}
