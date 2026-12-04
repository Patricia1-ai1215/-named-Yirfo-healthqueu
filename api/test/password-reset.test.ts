import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import request from 'supertest';

import { app, bearer, makeStaff, setupDb, STRONG_PASSWORD, teardownDb, uniqueEmail } from './helpers.js';

// 23.1 — forgot/reset password (US36).

describe('POST /auth/forgot-password + /auth/reset-password', () => {
  before(setupDb);
  after(teardownDb);

  it('always answers 202 — unknown emails are not revealed', async () => {
    const res = await request(app)
      .post('/api/v1/auth/forgot-password')
      .send({ email: 'ghost@nowhere.bf' });
    assert.equal(res.status, 202);
    assert.equal(res.body.resetToken, undefined);
  });

  it('issues a one-time token for a known email (test env exposes it)', async () => {
    const email = uniqueEmail('reset');
    await request(app).post('/api/v1/auth/register').send({ name: 'Reset User', email, password: STRONG_PASSWORD });

    const res = await request(app).post('/api/v1/auth/forgot-password').send({ email });
    assert.equal(res.status, 202);
    assert.ok(res.body.resetToken);
  });

  it('422 for a weak new password', async () => {
    const email = uniqueEmail('reset2');
    const register = await request(app)
      .post('/api/v1/auth/register')
      .send({ name: 'Reset 2', email, password: STRONG_PASSWORD });
    const token = (await request(app).post('/api/v1/auth/forgot-password').send({ email })).body.resetToken;

    const res = await request(app)
      .post('/api/v1/auth/reset-password')
      .send({ token, password: 'short' });
    assert.equal(res.status, 422);
    void register;
  });

  it('401 for an invalid token', async () => {
    const res = await request(app)
      .post('/api/v1/auth/reset-password')
      .send({ token: 'a'.repeat(40), password: 'NewStrong1!pass' });
    assert.equal(res.status, 401);
    assert.equal(res.body.error.code, 'INVALID_RESET_TOKEN');
  });

  it('full cycle: reset → 204, new password logs in, old refresh revoked, token single-use', async () => {
    const { makeStaff } = await import('./helpers.js');
    const staff = await makeStaff('RECEPTIONIST');
    const email = staff.email;

    const forgot = await request(app).post('/api/v1/auth/forgot-password').send({ email });
    const token = forgot.body.resetToken;

    const reset = await request(app)
      .post('/api/v1/auth/reset-password')
      .send({ token, password: 'BrandNew1!pass' });
    assert.equal(reset.status, 204);

    // Old refresh token must be dead (sessions revoked on credential change).
    const oldRefresh = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: staff.refreshToken });
    assert.equal(oldRefresh.status, 401);

    // New password works; old password fails.
    const newLogin = await request(app).post('/api/v1/auth/login').send({ email, password: 'BrandNew1!pass' });
    assert.equal(newLogin.status, 200);
    const oldLogin = await request(app).post('/api/v1/auth/login').send({ email, password: STRONG_PASSWORD });
    assert.equal(oldLogin.status, 401);

    // The token cannot be reused.
    const reuse = await request(app)
      .post('/api/v1/auth/reset-password')
      .send({ token, password: 'AnotherNew1!x' });
    assert.equal(reuse.status, 401);

    void bearer;
  });
});
