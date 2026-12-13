// Best-effort parse of a JSON prefix while it streams, so the UI can render fields as they arrive.
// Linear scan, no regex backtracking. Returns undefined until something parseable exists.
// Never used for validation: the final text is always parsed strictly with JSON.parse.

export function parsePartialJson(text) {
  const s = stripFence(text);
  const start = s.search(/[{[]/);
  if (start < 0) return undefined;
  const stack = [];
  let inStr = false;
  let esc = false;
  let lastSafe = -1; // index after the last complete value/member boundary
  let lastSafeStack = null;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '{' || c === '[') stack.push(c === '{' ? '}' : ']');
    else if (c === '}' || c === ']') {
      stack.pop();
      if (!stack.length) return tryParse(s.slice(start, i + 1));
      lastSafe = i + 1;
      lastSafeStack = stack.slice();
    } else if (c === ',') {
      lastSafe = i;
      lastSafeStack = stack.slice();
    }
  }
  // 1) Close an open string in place: shows a half-written field value as it streams.
  if (inStr) {
    let body = s.slice(start);
    if (esc) body = body.slice(0, -1);
    const closed = tryParse(body + '"' + closeAll(stack));
    if (closed !== undefined) return closed;
  }
  // 2) Close everything as-is (e.g. a complete number or literal at the end).
  const asIs = tryParse(s.slice(start) + closeAll(stack));
  if (asIs !== undefined) return asIs;
  // 3) Fall back to the last member boundary.
  if (lastSafe > start) return tryParse(s.slice(start, lastSafe) + closeAll(lastSafeStack));
  return tryParse(s.slice(start, start + 1) + closeAll(stack.slice(0, 1)));
}

const closeAll = (stack) => stack.slice().reverse().join('');

function tryParse(t) {
  try {
    return JSON.parse(t);
  } catch {
    return undefined;
  }
}

export function stripFence(text) {
  return text.replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '');
}
