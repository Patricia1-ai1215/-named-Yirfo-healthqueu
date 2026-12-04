import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';

import { User } from '../src/modules/auth/user.model.js';
import {
  app,
  bearer,
  clearDb,
  createUserDirect,
  registerPatient,
  setupDb,
  STRONG_PASSWORD,
  teardownDb,
  uniqueEmail,
  WRONG_PASSWORD,
} from './helpers.js';

before(setupDb);
after(teardownDb);
beforeEach(clearDb);

const API = '/api/v1/auth';

describe('POST /api/v1/auth/register', () => {
  it('creates a PATIENT and returns user + tokens', async () => {
    const res = await request(app)
      .post(`${API}/register`)
      .send({ name: 'Awa Kaboré', email: uniqueEmail('awa'), password: STRONG_PASSWORD });

    assert.equal(res.status, 201);
    assert.equal(res.body.user.role, 'PATIENT');
    assert.equal(typeof res.body.accessToken, 'string');
    assert.equal(typeof res.body.refreshToken, 'string');
    assert.equal(res.body.user.passwordHash, undefined); // API3: no secrets in output
  });

  it('ignores injected role / isActive — mass assignment defence (cahier section 2)', async () => {
    const res = await request(app)
      .post(`${API}/register`)
      .send({
        name: 'Sneaky Snake',
        email: uniqueEmail('sneak'),
        password: STRONG_PASSWORD,
        role: 'ADMIN',
        isActive: false,
        mustChangePassword: false,
        failedLogins: -100,
      });

    assert.equal(res.status, 201);
    assert.equal(res.body.user.role, 'PATIENT', 'role from the body must never be accepted');
    const saved = await User.findById(res.body.user.id).select('+failedLogins');
    assert.equal(saved?.isActive, true);
    assert.equal(saved?.failedLogins, 0);
  });

  it('409 EMAIL_TAKEN on a duplicate email', async () => {
    const email = uniqueEmail('dup');
    await request(app).post(`${API}/register`).send({ name: 'Awa', email, password: STRONG_PASSWORD });
    const res = await request(app)
      .post(`${API}/register`)
      .send({ name: 'Bob', email, password: STRONG_PASSWORD });

    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'EMAIL_TAKEN');
  });

  it('422 with per-field details on a weak password', async () => {
    const res = await request(app)
      .post(`${API}/register`)
      .send({ name: 'Awa', email: uniqueEmail(), password: 'short' });

    assert.equal(res.status, 422);
    assert.equal(res.body.error.code, 'VALIDATION_ERROR');
    assert.equal(res.body.error.details[0].field, 'body.password');
    assert.ok(res.body.error.requestId);
  });

  it('422 on a malformed email', async () => {
    const res = await request(app)
      .post(`${API}/register`)
      .send({ name: 'Awa', email: 'not-an-email', password: STRONG_PASSWORD });
    assert.equal(res.status, 422);
  });
});

describe('POST /api/v1/auth/login', () => {
  it('returns tokens for correct credentials', async () => {
    const email = uniqueEmail('login');
    await request(app).post(`${API}/register`).send({ name: 'Awa', email, password: STRONG_PASSWORD });
    const res = await request(app).post(`${API}/login`).send({ email, password: STRONG_PASSWORD });

    assert.equal(res.status, 200);
    assert.equal(res.body.user.email, email);
    assert.ok(res.body.accessToken);
    assert.ok(res.body.refreshToken);
  });

  it('answers IDENTICALLY for unknown email and wrong password (23.1)', async () => {
    const registered = await registerPatient();

    const unknown = await request(app)
      .post(`${API}/login`)
      .send({ email: 'ghost@test.dev', password: STRONG_PASSWORD });
    const wrong = await request(app)
      .post(`${API}/login`)
      .send({ email: registered.user.email, password: WRONG_PASSWORD });

    assert.equal(unknown.status, 401);
    assert.equal(wrong.status, 401);
    assert.equal(unknown.body.error.code, wrong.body.error.code);
    assert.equal(unknown.body.error.message, wrong.body.error.message);
  });

  it('locks the account after 5 failed attempts: 429 even with the right password', async () => {
    const registered = await registerPatient();

    for (let attempt = 0; attempt < 5; attempt++) {
      const res = await request(app)
        .post(`${API}/login`)
        .send({ email: registered.user.email, password: WRONG_PASSWORD });
      assert.equal(res.status, 401);
    }

    const locked = await request(app)
      .post(`${API}/login`)
      .send({ email: registered.user.email, password: STRONG_PASSWORD });
    assert.equal(locked.status, 429);
    assert.equal(locked.body.error.code, 'ACCOUNT_LOCKED');
  });
});

describe('POST /api/v1/auth/refresh — rotation and reuse detection (8.1)', () => {
  it('rotates: the pair changes, the old refresh token is refused', async () => {
    const session = await registerPatient();

    const first = await request(app)
      .post(`${API}/refresh`)
      .send({ refreshToken: session.refreshToken });
    assert.equal(first.status, 200);
    assert.notEqual(first.body.refreshToken, session.refreshToken);
    assert.ok(first.body.accessToken);

    const replay = await request(app)
      .post(`${API}/refresh`)
      .send({ refreshToken: session.refreshToken });
    assert.equal(replay.status, 401);
    assert.equal(replay.body.error.code, 'SESSION_REUSED');
  });

  it('after reuse detection, the WHOLE family is revoked — even the new token', async () => {
    const session = await registerPatient();

    const rotated = await request(app)
      .post(`${API}/refresh`)
      .send({ refreshToken: session.refreshToken });

    await request(app).post(`${API}/refresh`).send({ refreshToken: session.refreshToken }); // reuse

    const stolen = await request(app)
      .post(`${API}/refresh`)
      .send({ refreshToken: rotated.body.refreshToken });
    assert.equal(stolen.status, 401, 'the token issued before the reuse must be dead too');
  });

  it('refuses an unknown refresh token', async () => {
    const res = await request(app).post(`${API}/refresh`).send({ refreshToken: 'x'.repeat(40) });
    assert.equal(res.status, 401);
    assert.equal(res.body.error.code, 'INVALID_REFRESH_TOKEN');
  });
});

describe('POST /api/v1/auth/logout', () => {
  it('revokes the session of the device whose refresh token was sent', async () => {
    const session = await registerPatient();

    const out = await request(app)
      .post(`${API}/logout`)
      .set(await bearer(session.accessToken))
      .send({ refreshToken: session.refreshToken });
    assert.equal(out.status, 204);

    const after = await request(app).post(`${API}/refresh`).send({ refreshToken: session.refreshToken });
    assert.equal(after.status, 401);
  });

  it('without a body, revokes ALL sessions of the user', async () => {
    const email = uniqueEmail('multi');
    await request(app).post(`${API}/register`).send({ name: 'Awa', email, password: STRONG_PASSWORD });
    const phone = await request(app).post(`${API}/login`).send({ email, password: STRONG_PASSWORD });

    const out = await request(app)
      .post(`${API}/logout`)
      .set(await bearer(phone.body.accessToken))
      .send();
    assert.equal(out.status, 204);

    const fromLaptop = await request(app).post(`${API}/refresh`).send({ refreshToken: phone.body.refreshToken });
    assert.equal(fromLaptop.status, 401);
  });

  it('requires authentication', async () => {
    const res = await request(app).post(`${API}/logout`).send({});
    assert.equal(res.status, 401);
  });
});

describe('GET /api/v1/auth/me', () => {
  it('returns the caller profile without secrets', async () => {
    const session = await registerPatient('Awa Kaboré');
    const res = await request(app).get(`${API}/me`).set(await bearer(session.accessToken));

    assert.equal(res.status, 200);
    assert.equal(res.body.user.name, 'Awa Kaboré');
    assert.equal(res.body.user.role, 'PATIENT');
    assert.equal(res.body.user.passwordHash, undefined);
    assert.equal(res.body.user.failedLogins, undefined);
  });

  it('401 without a token', async () => {
    assert.equal((await request(app).get(`${API}/me`)).status, 401);
  });

  it('401 with a garbage token', async () => {
    const res = await request(app).get(`${API}/me`).set(await bearer('not-a-jwt'));
    assert.equal(res.status, 401);
  });
});

describe('POST /api/v1/auth/change-password', () => {
  it('changes the password: old one stops working, new one logs in', async () => {
    const session = await registerPatient();

    const changed = await request(app)
      .post(`${API}/change-password`)
      .set(await bearer(session.accessToken))
      .send({ currentPassword: STRONG_PASSWORD, newPassword: 'NewPass#2026' });
    assert.equal(changed.status, 204);

    const old = await request(app)
      .post(`${API}/login`)
      .send({ email: session.user.email, password: STRONG_PASSWORD });
    assert.equal(old.status, 401);

    const fresh = await request(app)
      .post(`${API}/login`)
      .send({ email: session.user.email, password: 'NewPass#2026' });
    assert.equal(fresh.status, 200);
  });

  it('401 when the current password is wrong', async () => {
    const session = await registerPatient();
    const res = await request(app)
      .post(`${API}/change-password`)
      .set(await bearer(session.accessToken))
      .send({ currentPassword: 'WrongCurrent1!', newPassword: 'NewPass#2026' });
    assert.equal(res.status, 401);
    assert.equal(res.body.error.code, 'INVALID_CREDENTIALS');
  });

  it('422 when the new password is weak', async () => {
    const session = await registerPatient();
    const res = await request(app)
      .post(`${API}/change-password`)
      .set(await bearer(session.accessToken))
      .send({ currentPassword: STRONG_PASSWORD, newPassword: 'short' });
    assert.equal(res.status, 422);
  });
});

describe('Account deactivation — R17', () => {
  it('a deactivated account is cut off immediately: 401 on /me, 403 on login', async () => {
    const session = await registerPatient();
    const userId = session.user.id;

    await User.updateOne({ _id: userId }, { isActive: false });

    const withToken = await request(app).get(`${API}/me`).set(await bearer(session.accessToken));
    assert.equal(withToken.status, 401, 'existing access token must stop working');

    const relogin = await request(app)
      .post(`${API}/login`)
      .send({ email: session.user.email, password: STRONG_PASSWORD });
    assert.equal(relogin.status, 403);
    assert.equal(relogin.body.error.code, 'ACCOUNT_DISABLED');
  });

  it('a deactivated account cannot refresh', async () => {
    const session = await registerPatient();
    await User.updateOne({ _id: session.user.id }, { isActive: false });

    const res = await request(app).post(`${API}/refresh`).send({ refreshToken: session.refreshToken });
    assert.equal(res.status, 401);
  });
});

describe('Staff accounts (R19)', () => {
  it('a staff account carries mustChangePassword and its clinic', async () => {
    const clinic = await import('./helpers.js').then((m) => m.seedClinic());
    const staff = await createUserDirect('RECEPTIONIST', { clinicId: clinic._id, mustChangePassword: true });

    const login = await request(app)
      .post(`${API}/login`)
      .send({ email: staff.email, password: STRONG_PASSWORD });
    assert.equal(login.status, 200);
    assert.equal(login.body.user.role, 'RECEPTIONIST');
    assert.equal(login.body.user.mustChangePassword, true);
    assert.equal(login.body.user.clinicId, clinic._id.toString());
  });
});
