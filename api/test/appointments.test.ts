import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import request from 'supertest';

import {
  MONDAY,
  app,
  bearer,
  bookSlot,
  makeDoctor,
  makePatient,
  seedClinic,
  seedDoctor,
  setupDb,
  teardownDb,
  TEST_NOW,
  useFrozenClock,
} from './helpers.js';
import { setClock } from '../src/shared/clock.js';

// Slots + appointments (cahier US03–US05, rules R6, R7 + section 4.2).
// The clock is frozen on Monday 2026-12-07 09:30 Ouagadougou time.

describe('GET /clinics/:id/doctors/:did/slots — US03', () => {
  before(setupDb);
  after(teardownDb);
  useFrozenClock();

  let clinicId: string;
  let otherClinicId: string;
  let doctorId: string;
  let patientToken: string;

  before(async () => {
    const clinic = await seedClinic();
    const other = await seedClinic({ name: 'Clinique B' });
    clinicId = clinic._id.toString();
    otherClinicId = other._id.toString();
    const doctor = await seedDoctor(clinicId);
    doctorId = doctor._id.toString();
    patientToken = (await makePatient()).accessToken;
  });

  it('computes the slot grid from the schedule (07:00–19:00 / 20 min = 36 slots)', async () => {
    const res = await request(app)
      .get(`/api/v1/clinics/${clinicId}/doctors/${doctorId}/slots?date=${MONDAY}`)
      .set(await bearer(patientToken));
    assert.equal(res.status, 200);
    assert.equal(res.body.data.slots.length, 36);
    assert.equal(res.body.data.slots[0].startTime, '07:00');
    assert.equal(res.body.data.slots[0].endTime, '07:20');
    // Frozen clock 07:30 → slots at or before 07:30 are unavailable (R7).
    const past = res.body.data.slots.filter((s: any) => s.startTime <= '07:30');
    assert.ok(past.every((s: any) => s.available === false));
    assert.ok(res.body.data.slots.find((s: any) => s.startTime === '07:40').available);
  });

  it('marks booked slots unavailable', async () => {
    const patient = await makePatient();
    await bookSlot(patient.accessToken, doctorId, MONDAY, '10:00');
    const res = await request(app)
      .get(`/api/v1/clinics/${clinicId}/doctors/${doctorId}/slots?date=${MONDAY}`)
      .set(await bearer(patientToken));
    const slot = res.body.data.slots.find((s: any) => s.startTime === '10:00');
    assert.equal(slot.available, false);
  });

  it('404 for an unknown doctor id', async () => {
    const res = await request(app)
      .get(`/api/v1/clinics/${clinicId}/doctors/ffffffffffffffffffffffff/slots?date=${MONDAY}`)
      .set(await bearer(patientToken));
    assert.equal(res.status, 404);
  });

  it('404 when the doctor belongs to another clinic (R5 — existence never revealed)', async () => {
    const otherDoctor = await seedDoctor(otherClinicId, { fullName: 'Dr Autre Clinique' });
    const res = await request(app)
      .get(`/api/v1/clinics/${clinicId}/doctors/${otherDoctor._id}/slots?date=${MONDAY}`)
      .set(await bearer(patientToken));
    assert.equal(res.status, 404);
  });

  it('422 for a malformed date', async () => {
    const res = await request(app)
      .get(`/api/v1/clinics/${clinicId}/doctors/${doctorId}/slots?date=07-12-2026`)
      .set(await bearer(patientToken));
    assert.equal(res.status, 422);
  });

  it('refuses non-patients with 403 (route matrix: PATIENT)', async () => {
    const { makeStaff } = await import('./helpers.js');
    const receptionist = await makeStaff('RECEPTIONIST', { clinicId });
    const res = await request(app)
      .get(`/api/v1/clinics/${clinicId}/doctors/${doctorId}/slots?date=${MONDAY}`)
      .set(await bearer(receptionist.accessToken));
    assert.equal(res.status, 403);
  });
});

describe('POST /appointments — US04 (R7)', () => {
  before(setupDb);
  after(teardownDb);
  useFrozenClock();

  let clinicId: string;
  let doctorId: string;
  let doctorBId: string;
  let patient: { accessToken: string };

  before(async () => {
    const clinic = await seedClinic();
    clinicId = clinic._id.toString();
    doctorId = (await seedDoctor(clinicId))._id.toString();
    doctorBId = (await seedDoctor(clinicId, { fullName: 'Dr B' }))._id.toString();
    patient = await makePatient();
  });

  it('books a free slot — 201', async () => {
    const { status, body } = await bookSlot(patient.accessToken, doctorId, MONDAY, '08:00');
    assert.equal(status, 201);
    assert.equal(body.data.status, 'BOOKED');
    assert.equal(body.data.endTime, '08:20'); // endTime computed by the server
    assert.equal(body.data.clinicId, clinicId); // derived from the doctor, never the client
  });

  it('404 for an unknown doctor', async () => {
    const { status } = await bookSlot(patient.accessToken, 'ffffffffffffffffffffffff', MONDAY, '08:00');
    assert.equal(status, 404);
  });

  it('422 PAST_DATE for a past day (server clock)', async () => {
    const { status, body } = await bookSlot(patient.accessToken, doctorId, '2026-12-06', '08:00');
    assert.equal(status, 422);
    assert.equal(body.error.code, 'PAST_DATE');
  });

  it('422 OUT_OF_SCHEDULE on a rest day', async () => {
    const { status, body } = await bookSlot(patient.accessToken, doctorId, '2026-12-08', '08:00');
    // Tuesday is in the default all-week schedule; use a doctor with MON-only schedule instead.
    const clinic = await seedClinic({ name: 'RestDay Clinic' });
    const monOnly = await seedDoctor(clinic._id.toString(), {
      schedule: [{ weekday: 1, start: '08:00', end: '12:00' }],
    });
    const res = await request(app)
      .post('/api/v1/appointments')
      .set(await bearer(patient.accessToken))
      .send({ doctorId: monOnly._id.toString(), date: '2026-12-08', startTime: '08:00' }); // Tuesday
    assert.equal(res.status, 422);
    assert.equal(res.body.error.code, 'OUT_OF_SCHEDULE');
    void status; void body;
  });

  it('422 SLOT_IN_PAST for a today slot that already started', async () => {
    const { status, body } = await bookSlot(patient.accessToken, doctorId, MONDAY, '07:20');
    assert.equal(status, 422);
    assert.equal(body.error.code, 'SLOT_IN_PAST');
  });

  it('422 OUT_OF_SCHEDULE for a slot not aligned on the grid', async () => {
    const { status, body } = await bookSlot(patient.accessToken, doctorId, MONDAY, '08:10');
    assert.equal(status, 422);
    assert.equal(body.error.code, 'OUT_OF_SCHEDULE');
  });

  it('409 APPOINTMENT_OVERLAP — same patient, same time, another doctor', async () => {
    await bookSlot(patient.accessToken, doctorId, MONDAY, '11:00'); // 11:00–11:20
    const { status, body } = await bookSlot(patient.accessToken, doctorBId, MONDAY, '11:00');
    assert.equal(status, 409);
    assert.equal(body.error.code, 'APPOINTMENT_OVERLAP');
  });
});

describe('R6 — a slot is booked exactly once (20 concurrent → 1×201, 19×409)', () => {
  before(setupDb);
  after(teardownDb);
  useFrozenClock();

  it('survives 20 simultaneous bookings of the same slot', async () => {
    const clinic = await seedClinic({ name: 'R6 Clinic' });
    const doctorId = (await seedDoctor(clinic._id.toString()))._id.toString();
    const patients = await Promise.all([...Array(20)].map(() => makePatient()));

    const results = await Promise.all(
      patients.map((p) => bookSlot(p.accessToken, doctorId, MONDAY, '10:00')),
    );
    const created = results.filter((r) => r.status === 201);
    const conflicts = results.filter((r) => r.status === 409 && r.body.error.code === 'SLOT_TAKEN');
    assert.equal(created.length, 1);
    assert.equal(conflicts.length, 19);
  });
});

describe('GET /appointments/me + DELETE /appointments/:id — US05, R4', () => {
  before(setupDb);
  after(teardownDb);
  useFrozenClock();

  let clinicId: string;
  let doctorId: string;
  let patientA: { accessToken: string; userId: string };
  let patientB: { accessToken: string };
  let appointmentId: string;

  before(async () => {
    const clinic = await seedClinic({ name: 'Cancel Clinic' });
    clinicId = clinic._id.toString();
    doctorId = (await seedDoctor(clinicId))._id.toString();
    patientA = await makePatient();
    patientB = await makePatient();
    const { id } = await bookSlot(patientA.accessToken, doctorId, MONDAY, '12:00');
    appointmentId = id!;
  });

  it('lists only my appointments (R4)', async () => {
    const res = await request(app).get('/api/v1/appointments/me').set(await bearer(patientA.accessToken));
    assert.equal(res.status, 200);
    assert.equal(res.body.data.length, 1);
    assert.equal(res.body.data[0].id, appointmentId);
    assert.equal(res.body.data[0].doctorName, 'Dr Joseph Kaboré');

    const resB = await request(app).get('/api/v1/appointments/me').set(await bearer(patientB.accessToken));
    assert.equal(resB.body.data.length, 0);
  });

  it('filters by status', async () => {
    const res = await request(app)
      .get('/api/v1/appointments/me?status=BOOKED')
      .set(await bearer(patientA.accessToken));
    assert.equal(res.body.data.length, 1);
    const res2 = await request(app)
      .get('/api/v1/appointments/me?status=CANCELLED')
      .set(await bearer(patientA.accessToken));
    assert.equal(res2.body.data.length, 0);
  });

  it('patient B cannot cancel patient A’s appointment — 404 (R4)', async () => {
    const res = await request(app)
      .delete(`/api/v1/appointments/${appointmentId}`)
      .set(await bearer(patientB.accessToken));
    assert.equal(res.status, 404);
  });

  it('409 when cancelling an appointment that already started', async () => {
    // Book a near slot, then let the clock pass it.
    const { id } = await bookSlot(patientA.accessToken, doctorId, MONDAY, '09:40');
    setClock(new Date('2026-12-07T10:00:00.000Z'));
    const res = await request(app)
      .delete(`/api/v1/appointments/${id}`)
      .set(await bearer(patientA.accessToken));
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'APPOINTMENT_IN_PAST');
  });

  it('owner cancels — 204, then the slot is free again (US05)', async () => {
    const res = await request(app)
      .delete(`/api/v1/appointments/${appointmentId}`)
      .set(await bearer(patientA.accessToken));
    assert.equal(res.status, 204);

    const rebook = await bookSlot(patientB.accessToken, doctorId, MONDAY, '12:00');
    assert.equal(rebook.status, 201);
  });

  it('409 when cancelling twice', async () => {
    const res = await request(app)
      .delete(`/api/v1/appointments/${appointmentId}`)
      .set(await bearer(patientA.accessToken));
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'INVALID_STATUS_TRANSITION');
  });
});

describe('PATCH /appointments/:id/status + QR — US16, R14', () => {
  before(setupDb);
  after(teardownDb);
  useFrozenClock();

  let clinicId: string;
  let doctorX: Awaited<ReturnType<typeof makeDoctor>>;
  let doctorY: Awaited<ReturnType<typeof makeDoctor>>;
  let patient: { accessToken: string };
  let appointmentId: string;

  before(async () => {
    const clinic = await seedClinic({ name: 'Patch Clinic' });
    clinicId = clinic._id.toString();
    doctorX = await makeDoctor(clinicId, { fullName: 'Dr X' });
    doctorY = await makeDoctor(clinicId, { fullName: 'Dr Y' });
    patient = await makePatient();
    const { id } = await bookSlot(patient.accessToken, doctorX.doctor._id.toString(), MONDAY, '13:00');
    appointmentId = id!;
  });

  it('doctor Y cannot patch doctor X’s appointment — 403 (R9)', async () => {
    const res = await request(app)
      .patch(`/api/v1/appointments/${appointmentId}/status`)
      .set(await bearer(doctorY.accessToken))
      .send({ status: 'DONE' });
    assert.equal(res.status, 403);
  });

  it('patient cannot patch — 403', async () => {
    const res = await request(app)
      .patch(`/api/v1/appointments/${appointmentId}/status`)
      .set(await bearer(patient.accessToken))
      .send({ status: 'DONE' });
    assert.equal(res.status, 403);
  });

  it('concerned doctor marks DONE — 200', async () => {
    const res = await request(app)
      .patch(`/api/v1/appointments/${appointmentId}/status`)
      .set(await bearer(doctorX.accessToken))
      .send({ status: 'DONE' });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.status, 'DONE');
  });

  it('409 for an invalid transition (DONE → NO_SHOW)', async () => {
    const res = await request(app)
      .patch(`/api/v1/appointments/${appointmentId}/status`)
      .set(await bearer(doctorX.accessToken))
      .send({ status: 'NO_SHOW' });
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'INVALID_STATUS_TRANSITION');
  });

  it('QR lifecycle: mint → check-in 201 → reuse 409 → forged token 401', async () => {
    // Fresh appointment for the QR flow.
    const patient2 = await makePatient();
    const { id } = await bookSlot(patient2.accessToken, doctorX.doctor._id.toString(), MONDAY, '14:00');

    const mint = await request(app).get(`/api/v1/appointments/${id}/qr`).set(await bearer(patient2.accessToken));
    assert.equal(mint.status, 200);
    const token = mint.body.data.token;

    const { makeStaff } = await import('./helpers.js');
    const receptionist = await makeStaff('RECEPTIONIST', { clinicId });

    const checkin = await request(app)
      .post(`/api/v1/clinics/${clinicId}/check-in/qr`)
      .set(await bearer(receptionist.accessToken))
      .send({ token });
    assert.equal(checkin.status, 201);
    assert.equal(checkin.body.data.appointmentId, id);

    const reuse = await request(app)
      .post(`/api/v1/clinics/${clinicId}/check-in/qr`)
      .set(await bearer(receptionist.accessToken))
      .send({ token });
    assert.equal(reuse.status, 409);
    assert.equal(reuse.body.error.code, 'ALREADY_CHECKED_IN');

    const forged = await request(app)
      .post(`/api/v1/clinics/${clinicId}/check-in/qr`)
      .set(await bearer(receptionist.accessToken))
      .send({ token: `${token}x` });
    assert.equal(forged.status, 401);
    assert.equal(forged.body.error.code, 'INVALID_QR');
  });

  it('QR minting is owner-only — 404 for another patient (R4)', async () => {
    const patient2 = await makePatient();
    const { id } = await bookSlot(patient2.accessToken, doctorX.doctor._id.toString(), MONDAY, '15:00');
    const stranger = await makePatient();
    const res = await request(app).get(`/api/v1/appointments/${id}/qr`).set(await bearer(stranger.accessToken));
    assert.equal(res.status, 404);
  });
});

// Keep the import used (TEST_NOW documents the frozen instant).
void TEST_NOW;
