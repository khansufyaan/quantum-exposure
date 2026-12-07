export async function getJson(fetchFn, url, init = {}, { timeoutMs = 12000, as = 'json' } = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetchFn(url, { ...init, signal: ctl.signal, headers: { accept: 'application/json', 'user-agent': 'quantum-exposure-prototype/0.1', ...(init.headers || {}) } });
    if (!r.ok) throw new Error(`HTTP ${r.status} from ${new URL(url).host}`);
    return as === 'text' ? await r.text() : await r.json();
  } finally { clearTimeout(t); }
}
// Try each base URL in order until one answers.
export async function firstOk(fetchFn, bases, path, opts) {
  let last;
  for (const b of bases) { try { return await getJson(fetchFn, b + path, {}, opts); } catch (e) { last = e; } }
  throw last;
}
export async function pool(items, n, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  }));
  return out;
}
