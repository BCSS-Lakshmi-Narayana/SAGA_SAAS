// Minimal in-memory fixed-window rate limiter (no dependency). Per process:
// behind several app instances each keeps its own count, which is still a
// useful brake on password guessing and reset-mail flooding.
const rateLimit = ({ windowMs = 15 * 60 * 1000, max = 20, keyFn, message } = {}) => {
  const hits = new Map();
  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.reset <= now) hits.delete(k);
  }, windowMs);
  if (sweep.unref) sweep.unref();

  return (req, res, next) => {
    const extra = keyFn ? String(keyFn(req) || '') : '';
    const key = `${req.ip}|${req.tenantId || ''}|${extra}`;
    const now = Date.now();
    let entry = hits.get(key);
    if (!entry || entry.reset <= now) {
      entry = { count: 0, reset: now + windowMs };
      hits.set(key, entry);
    }
    entry.count += 1;
    if (entry.count > max) {
      res.set('Retry-After', String(Math.ceil((entry.reset - now) / 1000)));
      return res.status(429).json({ message: message || 'Too many attempts. Please try again later.' });
    }
    return next();
  };
};

module.exports = { rateLimit };
