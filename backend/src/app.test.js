import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import express from 'express';
import { createApp } from './app.js';
import { createBrowserRequestGuard, createLoginRateLimiter } from './middleware/security.js';
import { requirePermission } from './modules/identity/auth.js';

describe('API foundation', () => {
  const app = createApp({ readinessCheck: () => false });
  it('reports liveness and database readiness', async () => {
    const live = await request(app).get('/health/live');
    assert.equal(live.status, 200);
    const notReady = await request(app).get('/health/ready');
    assert.equal(notReady.status, 503);
    const readyApp = createApp({ readinessCheck: () => true });
    assert.equal((await request(readyApp).get('/health/ready')).status, 200);
  });
  it('returns consistent not-found response and no public registration route', async () => {
    assert.equal((await request(app).get('/unknown')).status, 404);
    assert.equal((await request(app).post('/api/v1/auth/register').set('Origin', 'http://127.0.0.1:5173').set('X-HRMS-Request', '1').send({})).status, 404);
  });
  it('requires a valid session before accessing employee and department APIs', async () => {
    assert.equal((await request(app).get('/api/v1/employees')).status, 401);
    assert.equal((await request(app).get('/api/v1/departments')).status, 401);
    assert.equal((await request(app).get('/api/v1/employees/507f1f77bcf86cd799439011')).status, 401);
    assert.equal((await request(app).get('/api/v1/employees/507f1f77bcf86cd799439011/history')).status, 401);
    assert.equal((await request(app).get('/api/v1/vacancies')).status, 401);
    assert.equal((await request(app).post('/api/v1/vacancies').set('Origin', 'http://127.0.0.1:5173').set('X-HRMS-Request', '1').send({})).status, 401);
    assert.equal((await request(app).patch('/api/v1/vacancies/507f1f77bcf86cd799439011/publish').set('Origin', 'http://127.0.0.1:5173').set('X-HRMS-Request', '1').send({})).status, 401);
    assert.equal((await request(app).get('/api/v1/applications')).status, 401);
    assert.equal((await request(app).post('/api/v1/applications').set('Origin', 'http://127.0.0.1:5173').set('X-HRMS-Request', '1').send({})).status, 401);
    assert.equal((await request(app).patch('/api/v1/applications/507f1f77bcf86cd799439011/stage').set('Origin', 'http://127.0.0.1:5173').set('X-HRMS-Request', '1').send({ stage: 'offer' })).status, 401);
    assert.equal((await request(app).get('/api/v1/onboarding')).status, 401);
    assert.equal((await request(app).patch('/api/v1/onboarding/507f1f77bcf86cd799439011/tasks/orientation').set('Origin', 'http://127.0.0.1:5173').set('X-HRMS-Request', '1').send({ completed: true })).status, 401);
    assert.equal((await request(app).get('/api/v1/not-a-route')).status, 404);
    assert.equal((await request(app).get('/api/v1/employees/507f1f77bcf86cd799439011/documents')).status, 401);
    assert.equal((await request(app).get('/api/v1/documents/507f1f77bcf86cd799439011/download')).status, 401);
    assert.equal((await request(app).get('/api/v1/employees/507f1f77bcf86cd799439011/contracts')).status, 401);
    assert.equal((await request(app).post('/api/v1/contracts').set('Origin', 'http://127.0.0.1:5173').set('X-HRMS-Request', '1').send({})).status, 401);
    assert.equal((await request(app).post('/api/v1/employees/507f1f77bcf86cd799439011/documents').set('Origin', 'http://127.0.0.1:5173').set('X-HRMS-Request', '1').field('category', 'contract')).status, 401);
    assert.equal((await request(app).patch('/api/v1/contracts/507f1f77bcf86cd799439011/activate').set('Origin', 'http://127.0.0.1:5173').set('X-HRMS-Request', '1').send({})).status, 401);
  });
  it('rejects malformed login payload before storage access', async () => {
    const response = await request(app).post('/api/v1/auth/login').set('Origin', 'http://127.0.0.1:5173').set('X-HRMS-Request', '1').send({ email: 'bad', password: '' });
    assert.equal(response.status, 400);
    assert.equal(response.body.error.code, 'VALIDATION_ERROR');
  });
  it('blocks unsafe requests without allowed origin and custom header', async () => {
    const response = await request(app).post('/api/v1/auth/login').send({});
    assert.equal(response.status, 403);
    assert.equal(response.body.error.code, 'CSRF_REJECTED');
  });
  it('rate-limits repeated login attempts', async () => {
    const testApp = express();
    testApp.use(createLoginRateLimiter({ windowMs: 60_000, maxAttempts: 2 }));
    testApp.post('/login', (_request, response) => response.sendStatus(200));
    await request(testApp).post('/login').expect(200);
    await request(testApp).post('/login').expect(200);
    const limited = await request(testApp).post('/login');
    assert.equal(limited.status, 429);
    assert.ok(limited.headers['retry-after']);
  });
  it('enforces permissions server-side', async () => {
    const guarded = express();
    guarded.get('/private', (req, _res, next) => { req.auth = { permissions: new Set(['employees.view']) }; next(); }, requirePermission('payroll.view'), (_req, res) => res.sendStatus(204));
    const response = await request(guarded).get('/private');
    assert.equal(response.status, 403);
    assert.equal(response.body.error.code, 'FORBIDDEN');
  });
  it('requires exact allowed origin and custom header on browser writes', async () => {
    const guarded = express();
    guarded.use(createBrowserRequestGuard(new Set(['https://hr.example.test'])));
    guarded.post('/write', (_req, res) => res.sendStatus(204));
    await request(guarded).post('/write').set('Origin', 'https://evil.example').set('X-HRMS-Request', '1').expect(403);
    await request(guarded).post('/write').set('Origin', 'https://hr.example.test').expect(403);
    await request(guarded).post('/write').set('Origin', 'https://hr.example.test').set('X-HRMS-Request', '1').expect(204);
  });
});