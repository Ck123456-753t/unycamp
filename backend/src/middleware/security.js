export function createLoginRateLimiter({ windowMs = 60_000, maxAttempts = 10 } = {}) {
  const attempts = new Map();
  return (request, response, next) => {
    const key = request.ip ?? request.socket.remoteAddress ?? 'unknown';
    const now = Date.now();
    let state = attempts.get(key);
    if (!state || state.resetAt <= now) {
      state = { count: 0, resetAt: now + windowMs };
      attempts.set(key, state);
    }
    state.count += 1;
    if (attempts.size > 10_000) {
      for (const [candidate, value] of attempts) if (value.resetAt <= now) attempts.delete(candidate);
      while (attempts.size > 10_000) attempts.delete(attempts.keys().next().value);
    }
    if (state.count > maxAttempts) {
      response.setHeader('Retry-After', String(Math.max(1, Math.ceil((state.resetAt - now) / 1000))));
      return response.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Too many sign-in attempts. Try again later.' } });
    }
    return next();
  };
}

export function createBrowserRequestGuard(allowedOrigins) {
  return (request, response, next) => {
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) return next();
    if (!allowedOrigins.has(request.get('origin')) || request.get('x-hrms-request') !== '1') {
      return response.status(403).json({ error: { code: 'CSRF_REJECTED', message: 'Request origin could not be verified' } });
    }
    return next();
  };
}