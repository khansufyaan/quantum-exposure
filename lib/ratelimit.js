// Best-effort limiter, kept in memory per function instance. It stops a casual script from
// burning through the upstream data sources; it is not a substitute for an edge rate limit.
const hits = new Map();

export function allow(key, limit = 20, windowMs = 60000) {
  const now = Date.now(), h = hits.get(key);
  if (!h || now > h.reset) {
    hits.set(key, { n: 1, reset: now + windowMs });
    if (hits.size > 5000) for (const [k, v] of hits) if (now > v.reset) hits.delete(k);
    return true;
  }
  h.n += 1;
  return h.n <= limit;
}
