import { scan, RequestError } from '../lib/scan.js';
import { allow } from '../lib/ratelimit.js';

export default async function handler(req, res) {
  res.setHeader('access-control-allow-origin', '*');
  res.setHeader('access-control-allow-headers', 'content-type');
  res.setHeader('access-control-allow-methods', 'POST, OPTIONS');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: { code: 'METHOD_NOT_ALLOWED', message: 'Use POST' } });
  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  if (!allow(ip)) {
    res.setHeader('retry-after', '60');
    return res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Too many checks from this network. Try again in a minute.' } });
  }
  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    const out = await scan(body, {
      alchemyKey: process.env.ALCHEMY_API_KEY || undefined,
      limit: Number(process.env.MAX_ADDRESSES || 25),
    });
    res.setHeader('cache-control', 'no-store');
    return res.status(200).json(out);
  } catch (e) {
    if (e instanceof RequestError) return res.status(e.status).json({ error: { code: e.code, message: e.message } });
    return res.status(500).json({ error: { code: 'INTERNAL', message: e.message } });
  }
}
