import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import request from 'supertest';

import {
  app,
  bearer,
  makeDoctor,
  makePatient,
  makeStaff,
  seedClinic,
  setupDb,
  teardownDb,
  useFrozenClock,
} from './helpers.js';
import { QueueTicket } from '../src/modules/tickets/queue-ticket.model.js';

// US10 — patient visit history (no medical data, R4 scope).

describe('GET /patients/me/visits', () => {
  before(setupDb);
  after(teardownDb);
  useFrozenClock();

  it('lists DONE tickets and DONE/NO_SHOW appointments, newest first — nothing else', async () => {
    const clinic = await seedClinic({ name: 'Visits Clinic' });
    const clinicId = clinic._id.toString();
    const doctor = await makeDoctor(clinicId);
    const patient = await makePatient();

    // 1) A finished walk-in ticket (yesterday's day string via direct insert).
    await QueueTicket.create({
      clinicId,
      patientId: patient.userId,
      day: '2026-12-01',
      number: 1,
      status: 'DONE',
      isActive: false,
      source: 'APP',
      doneAt: new Date('2026-12-01T10:00:00Z'),
    });
    // 2) A cancelled ticket — must NOT appear.
    await QueueTicket.create({
      clinicId,
      patientId: patient.userId,
      day: '2026-12-02',
      number: 2,
      status: 'CANCELLED',
      isActive: false,
      source: 'APP',
      cancelReason: 'PATIENT_CANCELLED',
    });

    // 3) A DONE appointment today.
    const book = await request(app)
      .post('/api/v1/appointments')
      .set(await bearer(patient.accessToken))
      .send({ doctorId: doctor.doctor._id.toString(), date: '2026-12-07', startTime: '10:00' });
    assert.equal(book.status, 201);
    await request(app)
      .patch(`/api/v1/appointments/${book.body.data.id}/status`)
      .set(await bearer(doctor.accessToken))
      .send({ status: 'DONE' });

    const res = await request(app).get('/api/v1/patients/me/visits').set(await bearer(patient.accessToken));
    assert.equal(res.status, 200);
    assert.equal(res.body.data.length, 2);
    assert.equal(res.body.data[0].date, '2026-12-07'); // newest first
    assert.equal(res.body.data[0].type, 'APPOINTMENT');
    assert.equal(res.body.data[0].doctorName, 'Dr Joseph Kaboré');
    assert.equal(res.body.data[1].type, 'QUEUE');
    assert.equal(res.body.data[1].clinicName, 'Visits Clinic');
    // No medical field anywhere in the payload.
    const serialized = JSON.stringify(res.body);
    assert.equal(/diagnos|prescription|treatment/i.test(serialized), false);
  });

  it('is scoped to the caller (R4) and paginated', async () => {
    const clinic = await seedClinic({ name: 'Visits B' });
    const other = await makePatient();
    await QueueTicket.create({
      clinicId: clinic._id,
      patientId: other.userId,
      day: '2026-12-03',
      number: 1,
      status: 'DONE',
      isActive: false,
      source: 'APP',
    });

    const stranger = await makePatient();
    const res = await request(app)
      .get('/api/v1/patients/me/visits?page=1&limit=20')
      .set(await bearer(stranger.accessToken));
    assert.equal(res.status, 200);
    assert.equal(res.body.data.length, 0);
    assert.equal(res.body.meta.total, 0);
  });

  it('401 without authentication', async () => {
    const res = await request(app).get('/api/v1/patients/me/visits');
    assert.equal(res.status, 401);
  });
});
