// In production, drop raw error text from 5xx JSON bodies. Handlers commonly answer
// `res.status(500).json({ message: 'Failed to X', error: err.message })`; `error` (and any
// `stack`) can hold database or file-system internals. A string `error` with no `message`
// becomes a generic message, so the client still has something to show.
const scrubServerErrors = (req, res, next) => {
  if (process.env.NODE_ENV !== 'production') return next();
  const json = res.json.bind(res);
  res.json = (body) => {
    if (res.statusCode >= 500 && body && typeof body === 'object' && !Array.isArray(body)
        && (typeof body.error === 'string' || body.stack)) {
      const { error, stack, ...rest } = body;
      if (typeof error === 'string') console.error(`[5xx] ${req.method} ${req.originalUrl}: ${error}`);
      return json({ ...rest, message: rest.message || 'Something went wrong. Please try again.' });
    }
    return json(body);
  };
  return next();
};

module.exports = scrubServerErrors;
