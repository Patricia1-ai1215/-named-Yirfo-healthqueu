import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import request from 'supertest';

import {
  app,
  bearer,
  makePatient,
  makeStaff,
  seedClinic,
  seedDoctor,
  setupDb,
  STRONG_PASSWORD,
  teardownDb,
  useFrozenClock,
} from './helpers.js';

// Administration space (US18, US32–US35, rules R16–R21, R26–R30).

describe('R16 — /admin/* is ADMIN-only', () => {
  before(setupDb);
  after(teardownDb);
  useFrozenClock();

  it('403 for every role other than ADMIN', async () => {
    const clinic = await seedClinic({ name: 'AdminGuard Clinic' });
    const patient = await makePatient();
    const receptionist = await makeStaff('RECEPTIONIST', { clinicId: clinic._id.toString() });
    const doctor = await makeStaff('DOCTOR', { clinicId: clinic._id.toString() });

    for (const session of [patient, receptionist, doctor]) {
      const res = await request(app).get('/api/v1/admin/users').set(await bearer(session.accessToken));
      assert.equal(res.status, 403);
    }
    const anon = await request(app).get('/api/v1/admin/users');
    assert.equal(anon.status, 401);
  });
});

describe('POST /admin/users — staff accounts (R16, R19)', () => {
  before(setupDb);
  after(teardownDb);
  useFrozenClock();

  let admin: { accessToken: string };
  let clinic: Awaited<ReturnType<typeof seedClinic>>;

  before(async () => {
    admin = await makeStaff('ADMIN');
    clinic = await seedClinic({ name: 'StaffClinic' });
  });

  it('creates a RECEPTIONIST with a one-time temporary password', async () => {
    const res = await request(app)
      .post('/api/v1/admin/users')
      .set(await bearer(admin.accessToken))
      .send({ name: 'Fatou Traoré', email: `fatou-${Date.now()}@yirfo.bf`, role: 'RECEPTIONIST', clinicId: clinic._id.toString() });
    assert.equal(res.status, 201);
    assert.equal(res.body.data.user.role, 'RECEPTIONIST');
    assert.equal(res.body.data.user.mustChangePassword, true);
    assert.ok(res.body.data.temporaryPassword.length >= 8);

    // R19 — the temporary password works for login.
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: res.body.data.user.email, password: res.body.data.temporaryPassword });
    assert.equal(login.status, 200);
  });

  it('creates a DOCTOR with the linked profile (user.doctorId set)', async () => {
    const res = await request(app)
      .post('/api/v1/admin/users')
      .set(await bearer(admin.accessToken))
      .send({
        name: 'Dr Nouveau',
        email: `nouveau-${Date.now()}@yirfo.bf`,
        role: 'DOCTOR',
        clinicId: clinic._id.toString(),
        doctor: { speciality: 'Cardiologie', slotMinutes: 30, schedule: [{ weekday: 1, start: '08:00', end: '12:00' }] },
      });
    assert.equal(res.status, 201);
    assert.ok(res.body.data.user.doctorId);

    const doctors = await request(app)
      .get(`/api/v1/clinics/${clinic._id}/doctors`)
      .set(await bearer(admin.accessToken));
    assert.ok(doctors.body.data.some((d: any) => d.speciality === 'Cardiologie'));
  });

  it('422 when RECEPTIONIST/DOCTOR has no clinicId, or DOCTOR has no profile', async () => {
    const missingClinic = await request(app)
      .post('/api/v1/admin/users')
      .set(await bearer(admin.accessToken))
      .send({ name: 'X', email: `x-${Date.now()}@yirfo.bf`, role: 'RECEPTIONIST' });
    assert.equal(missingClinic.status, 422);

    const missingProfile = await request(app)
      .post('/api/v1/admin/users')
      .set(await bearer(admin.accessToken))
      .send({ name: 'X', email: `y-${Date.now()}@yirfo.bf`, role: 'DOCTOR', clinicId: clinic._id.toString() });
    assert.equal(missingProfile.status, 422);
  });

  it('409 EMAIL_TAKEN on duplicate email', async () => {
    const email = `dup-${Date.now()}@yirfo.bf`;
    const first = await request(app)
      .post('/api/v1/admin/users')
      .set(await bearer(admin.accessToken))
      .send({ name: 'Dup', email, role: 'ADMIN' });
    assert.equal(first.status, 201);
    const second = await request(app)
      .post('/api/v1/admin/users')
      .set(await bearer(admin.accessToken))
      .send({ name: 'Dup', email, role: 'ADMIN' });
    assert.equal(second.status, 409);
  });
});

describe('R17/R18 — deactivate accounts, protect the last admin', () => {
  before(setupDb);
  after(teardownDb);
  useFrozenClock();

  let admin1: Awaited<ReturnType<typeof makeStaff>>;
  let admin2: Awaited<ReturnType<typeof makeStaff>>;
  let receptionist: Awaited<ReturnType<typeof makeStaff>>;

  before(async () => {
    admin1 = await makeStaff('ADMIN');
    admin2 = await makeStaff('ADMIN');
    const clinic = await seedClinic({ name: 'R17 Clinic' });
    receptionist = await makeStaff('RECEPTIONIST', { clinicId: clinic._id.toString() });
  });

  it('an admin cannot deactivate themselves — 409 LAST_ADMIN (R18)', async () => {
    const res = await request(app)
      .patch(`/api/v1/admin/users/${admin1.userId}`)
      .set(await bearer(admin1.accessToken))
      .send({ isActive: false });
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'LAST_ADMIN');
  });

  it('deactivation revokes sessions immediately (R17)', async () => {
    // deactivate admin2 BY admin1 → admin2's refresh must stop working.
    const res = await request(app)
      .patch(`/api/v1/admin/users/${admin2.userId}`)
      .set(await bearer(admin1.accessToken))
      .send({ isActive: false });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.isActive, false);

    const refresh = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: admin2.refreshToken });
    assert.equal(refresh.status, 401);

    // and the access token stops working right away (fresh DB read per request)
    const probe = await request(app).get('/api/v1/admin/users').set(await bearer(admin2.accessToken));
    assert.equal(probe.status, 401);
  });

  it('re-activation works', async () => {
    const res = await request(app)
      .patch(`/api/v1/admin/users/${admin2.userId}`)
      .set(await bearer(admin1.accessToken))
      .send({ isActive: true });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.isActive, true);
  });

  it('reset-password issues a new temporary password and kills old sessions (R19)', async () => {
    const res = await request(app)
      .post(`/api/v1/admin/users/${receptionist.userId}/reset-password`)
      .set(await bearer(admin1.accessToken));
    assert.equal(res.status, 200);
    const temp = res.body.data.temporaryPassword;

    const oldSession = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: receptionist.refreshToken });
    assert.equal(oldSession.status, 401);

    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: receptionist.email, password: temp });
    assert.equal(login.status, 200);
    void STRONG_PASSWORD;
  });
});

describe('Clinics / doctors / schedules administration (US33)', () => {
  before(setupDb);
  after(teardownDb);
  useFrozenClock();

  let admin: Awaited<ReturnType<typeof makeStaff>>;

  before(async () => {
    admin = await makeStaff('ADMIN');
    await makePatient(); // the stats endpoint counts patients too
    // one staff creation so the audit journal has a STAFF_CREATED entry
    const created = await request(app)
      .post('/api/v1/admin/users')
      .set(await bearer(admin.accessToken))
      .send({ name: 'Audited Staff', email: `audited-${Date.now()}@yirfo.bf`, role: 'ADMIN' });
    assert.equal(created.status, 201);
  });

  it('creates a clinic — 201, then patches it — 200', async () => {
    const created = await request(app)
      .post('/api/v1/admin/clinics')
      .set(await bearer(admin.accessToken))
      .send({
        name: 'Clinique Nouvelle',
        address: 'Secteur 30',
        city: 'Ouagadougou',
        openingHours: [{ weekday: 1, open: '08:00', close: '17:00' }],
        avgConsultationMinutesDefault: 15,
      });
    assert.equal(created.status, 201);
    const clinicId = created.body.data.id;

    const patched = await request(app)
      .patch(`/api/v1/admin/clinics/${clinicId}`)
      .set(await bearer(admin.accessToken))
      .send({ city: 'Bobo-Dioulasso' });
    assert.equal(patched.status, 200);
    assert.equal(patched.body.data.city, 'Bobo-Dioulasso');
  });

  it('422 on overlapping schedule windows', async () => {
    const created = await request(app)
      .post('/api/v1/admin/clinics')
      .set(await bearer(admin.accessToken))
      .send({ name: 'Sched Clinic', address: 'Avenue de la Nation', city: 'Ouagadougou' });
    const clinicId = created.body.data.id;

    const bad = await request(app)
      .put(`/api/v1/admin/doctors/x/schedule`)
      .set(await bearer(admin.accessToken))
      .send({ schedule: [{ weekday: 1, start: '08:00', end: '12:00' }] });
    void bad;

    const doctor = await seedDoctor(clinicId);
    const overlap = await request(app)
      .put(`/api/v1/admin/doctors/${doctor._id}/schedule`)
      .set(await bearer(admin.accessToken))
      .send({
        schedule: [
          { weekday: 1, start: '08:00', end: '12:00' },
          { weekday: 1, start: '10:00', end: '14:00' },
        ],
      });
    assert.equal(overlap.status, 422);

    const good = await request(app)
      .put(`/api/v1/admin/doctors/${doctor._id}/schedule`)
      .set(await bearer(admin.accessToken))
      .send({
        schedule: [
          { weekday: 1, start: '08:00', end: '12:00' },
          { weekday: 1, start: '14:00', end: '18:00' },
        ],
        slotMinutes: 15,
      });
    assert.equal(good.status, 200);
    assert.equal(good.body.data.slotMinutes, 15);
    assert.equal(good.body.data.schedule.length, 2);
  });

  it('admin stats + admin-wide audit journal', async () => {
    const stats = await request(app).get('/api/v1/admin/stats').set(await bearer(admin.accessToken));
    assert.equal(stats.status, 200);
    assert.ok(stats.body.data.clinics >= 1);
    assert.ok(stats.body.data.patients >= 1);

    const logs = await request(app)
      .get('/api/v1/admin/audit-logs?action=STAFF_CREATED')
      .set(await bearer(admin.accessToken));
    assert.equal(logs.status, 200);
    assert.ok(logs.body.data.length >= 1);
    assert.ok(logs.body.data.every((log: any) => log.action === 'STAFF_CREATED'));
  });
});

describe('R26–R30 — clinic images (S3-gated)', () => {
  before(setupDb);
  after(teardownDb);
  useFrozenClock();

  let admin: Awaited<ReturnType<typeof makeStaff>>;
  let clinicId: string;

  before(async () => {
    admin = await makeStaff('ADMIN');
    const clinic = await seedClinic({ name: 'Images Clinic' });
    clinicId = clinic._id.toString();
  });

  it('422 for a forbidden type', async () => {
    const res = await request(app)
      .post(`/api/v1/admin/clinics/${clinicId}/images/upload-url`)
      .set(await bearer(admin.accessToken))
      .send({ kind: 'LOGO', contentType: 'image/svg+xml', sizeBytes: 1000 });
    assert.equal(res.status, 422);
  });

  it('422 for an oversized logo (R27: 2 MB cap)', async () => {
    const res = await request(app)
      .post(`/api/v1/admin/clinics/${clinicId}/images/upload-url`)
      .set(await bearer(admin.accessToken))
      .send({ kind: 'LOGO', contentType: 'image/png', sizeBytes: 3 * 1024 * 1024 });
    assert.equal(res.status, 422);
  });

  it('503 S3_NOT_CONFIGURED when storage credentials are absent (documented)', async () => {
    const res = await request(app)
      .post(`/api/v1/admin/clinics/${clinicId}/images/upload-url`)
      .set(await bearer(admin.accessToken))
      .send({ kind: 'LOGO', contentType: 'image/png', sizeBytes: 1000 });
    assert.equal(res.status, 503);
    assert.equal(res.body.error.code, 'S3_NOT_CONFIGURED');
  });
});
