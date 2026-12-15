import express from 'express';
import cors from 'cors';
import pino from 'pino';
import { z } from 'zod';
import { databaseReady } from './database/connect.js';
import { env } from './config/env.js';
import { clearSessionCookie, login, requireAuth, revokeCurrentSession, setSessionCookie } from './modules/identity/auth.js';
import { AuditEvent } from './modules/identity/models.js';
import { createBrowserRequestGuard, createLoginRateLimiter } from './middleware/security.js';
import { peopleRouter } from './modules/people/routes.js';
import { recruitmentRouter } from './modules/recruitment/routes.js';
import { contractsRouter } from './modules/contracts/routes.js';

const loginSchema = z.object({ email: z.string().email().max(254), password: z.string().min(1).max(200), tenantSlug: z.string().min(3).max(63).optional() }).strict();
export const logger = pino({ level: process.env.LOG_LEVEL ?? 'info', redact: ['req.headers.authorization', 'req.headers.cookie'] });

export function createApp({ readinessCheck } = {}) {
  const app = express();
  app.disable('x-powered-by');
  const allowedOrigins = new Set(env.FRONTEND_ORIGINS.split(',').map((origin) => origin.trim()).filter(Boolean));
  app.use(cors({ credentials: true, origin(origin, callback) { callback(null, !origin || allowedOrigins.has(origin)); } }));
  app.use(createBrowserRequestGuard(allowedOrigins));
  app.use(express.json({ limit: '1mb' }));
  app.get('/health/live', (_request, response) => response.status(200).json({ status: 'ok' }));
  app.get('/health/ready', (_request, response) => {
    const ready = (readinessCheck ?? databaseReady)();
    response.status(ready ? 200 : 503).json({ status: ready ? 'ready' : 'not_ready' });
  });

  app.post('/api/v1/auth/login', createLoginRateLimiter(), async (request, response, next) => {
    const input = loginSchema.safeParse(request.body);
    if (!input.success) return response.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid sign-in details' } });
    try {
      const result = await login(input.data.email, input.data.password, input.data.tenantSlug);
      if (!result) return response.status(401).json({ error: { code: 'INVALID_CREDENTIALS', message: 'Email or password is incorrect' } });
      if ('requiresTenantSelection' in result) return response.status(400).json({ error: { code: 'TENANT_SELECTION_REQUIRED', message: 'Specify your institution to continue' } });
      setSessionCookie(response, result.token);
      await AuditEvent.create({ tenantId: result.tenantId, actorUserId: result.userId, action: 'auth.login', resourceType: 'session', outcome: 'success' });
      return response.status(200).json({ userId: result.userId, tenantId: result.tenantId });
    } catch (error) { return next(error); }
  });

  app.get('/api/v1/auth/session', requireAuth, (request, response) => {
    const { userId, tenantId, permissions } = request.auth;
    return response.status(200).json({ userId, tenantId, permissions: [...permissions] });
  });
  app.post('/api/v1/auth/logout', requireAuth, async (request, response, next) => {
    try {
      await revokeCurrentSession(request);
      await AuditEvent.create({ tenantId: request.auth.tenantId, actorUserId: request.auth.userId, action: 'auth.logout', resourceType: 'session', outcome: 'success' });
      clearSessionCookie(response);
      return response.status(204).end();
    } catch (error) { return next(error); }
  });
  app.use('/api/v1', peopleRouter);
  app.use('/api/v1', recruitmentRouter);
  app.use('/api/v1', contractsRouter);
  app.use((_request, response) => response.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found' } }));
  app.use((error, _request, response, _next) => {
    if (error?.code === 'LIMIT_FILE_SIZE') return response.status(413).json({ error: { code: 'FILE_TOO_LARGE', message: 'File exceeds the 8 MB upload limit' } });
    if (error?.name === 'MulterError') return response.status(400).json({ error: { code: 'INVALID_UPLOAD', message: 'Upload must contain exactly one supported file' } });
    logger.error({ err: error }, 'Request failed');
    response.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred' } });
  });
  return app;
}