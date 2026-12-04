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
  makeStaff,
  seedClinic,
  setClock,
  setupDb,
  teardownDb,
  useFrozenClock,
} from './helpers.js';

// Doctor space (US15–US16, US37–US41, rules R9, R22–R25).

describe('GET /doctors/me/today — US15, R9', () => {
  before(setupDb);
  after(teardownDb);
  useFrozenClock();

  let clinicId: string;
  let doctorX: Awaited<ReturnType<typeof makeDoctor>>;
  let doctorY: Awaited<ReturnType<typeof makeDoctor>>;

  before(async () => {
    const clinic = await seedClinic({ name: 'Day Clinic' });
    clinicId = clinic._id.toString();
    doctorX = await makeDoctor(clinicId, { fullName: 'Dr X' });
    doctorY = await makeDoctor(clinicId, { fullName: 'Dr Y' });
  });

  it('lists today’s appointments and assigned tickets, in order', async () => {
    const patient = await makePatient();
    await bookSlot(patient.accessToken, doctorX.doctor._id.toString(), MONDAY, '10:00');
    await bookSlot(patient.accessToken, doctorX.doctor._id.toString(), MONDAY, '08:00');

    const res = await request(app).get('/api/v1/doctors/me/today').set(await bearer(doctorX.accessToken));
    assert.equal(res.status, 200);
    assert.equal(res.body.day, MONDAY);
    assert.equal(res.body.data.length, 2);
    assert.equal(res.body.data[0].time, '08:00'); // sorted by time
    assert.equal(res.body.summary.toSee, 2);
    assert.equal(res.body.summary.seen, 0);
  });

  it('doctor X never sees doctor Y’s patients (R9)', async () => {
    const patient = await makePatient();
    await bookSlot(patient.accessToken, doctorY.doctor._id.toString(), MONDAY, '11:00');

    const res = await request(app).get('/api/v1/doctors/me/today').set(await bearer(doctorX.accessToken));
    const times = res.body.data.map((item: any) => item.time);
    assert.equal(times.includes('11:00'), false);
  });

  it('queue tickets assigned via call-next appear as QUEUE items', async () => {
    const receptionist = await makeStaff('RECEPTIONIST', { clinicId });
    const patient = await makePatient();
    await request(app).post(`/api/v1/clinics/${clinicId}/tickets`).set(await bearer(patient.accessToken));
    const call = await request(app)
      .post(`/api/v1/clinics/${clinicId}/queue/next`)
      .set(await bearer(receptionist.accessToken))
      .send({ doctorId: doctorX.doctor._id.toString() });
    assert.equal(call.status, 200);

    const res = await request(app).get('/api/v1/doctors/me/today').set(await bearer(doctorX.accessToken));
    const ticketItems = res.body.data.filter((item: any) => item.type === 'TICKET');
    assert.equal(ticketItems.length, 1);
    assert.equal(ticketItems[0].status, 'CALLED');
    assert.equal(ticketItems[0].source, 'QUEUE');
  });

  it('DOCTOR without a linked profile — 403 DOCTOR_PROFILE_MISSING', async () => {
    const orphan = await makeStaff('DOCTOR', { clinicId });
    const res = await request(app).get('/api/v1/doctors/me/today').set(await bearer(orphan.accessToken));
    assert.equal(res.status, 403);
    assert.equal(res.body.error.code, 'DOCTOR_PROFILE_MISSING');
  });

  it('patient gets 403 on the doctor space', async () => {
    const patient = await makePatient();
    const res = await request(app).get('/api/v1/doctors/me/today').set(await bearer(patient.accessToken));
    assert.equal(res.status, 403);
  });
});

describe('PATCH /doctors/me/today/status — R22/R23 controlled bulk', () => {
  before(setupDb);
  after(teardownDb);
  useFrozenClock();

  let clinicId: string;
  let doctorX: Awaited<ReturnType<typeof makeDoctor>>;
  let doctorY: Awaited<ReturnType<typeof makeDoctor>>;
  let apptId: string;

  before(async () => {
    const clinic = await seedClinic({ name: 'Bulk Clinic' });
    clinicId = clinic._id.toString();
    doctorX = await makeDoctor(clinicId, { fullName: 'Dr Bulk X' });
    doctorY = await makeDoctor(clinicId, { fullName: 'Dr Bulk Y' });
    const patient = await makePatient();
    const { id } = await bookSlot(patient.accessToken, doctorX.doctor._id.toString(), MONDAY, '09:40');
    apptId = id!;
  });

  it('marks one appointment DONE — returns a batchId', async () => {
    const res = await request(app)
      .patch('/api/v1/doctors/me/today/status')
      .set(await bearer(doctorX.accessToken))
      .send({ items: [{ type: 'APPOINTMENT', id: apptId, status: 'DONE' }] });
    assert.equal(res.status, 200);
    assert.equal(res.body.updated, 1);
    assert.equal(res.body.failed, 0);
    assert.ok(res.body.batchId.length > 10);
  });

  it('re-sending the same item is idempotent (R23)', async () => {
    const res = await request(app)
      .patch('/api/v1/doctors/me/today/status')
      .set(await bearer(doctorX.accessToken))
      .send({ items: [{ type: 'APPOINTMENT', id: apptId, status: 'DONE' }] });
    assert.equal(res.status, 200);
    assert.equal(res.body.updated, 1);
    assert.equal(res.body.failed, 0);
    assert.equal(res.body.batchId, ''); // nothing changed → no batch
  });

  it('a foreign doctor’s item fails alone without blocking the others (R22)', async () => {
    const patient = await makePatient();
    const { id: foreignId } = await bookSlot(patient.accessToken, doctorY.doctor._id.toString(), MONDAY, '10:00');
    const { id: mineId } = await bookSlot(patient.accessToken, doctorX.doctor._id.toString(), MONDAY, '10:40');

    const res = await request(app)
      .patch('/api/v1/doctors/me/today/status')
      .set(await bearer(doctorX.accessToken))
      .send({
        items: [
          { type: 'APPOINTMENT', id: foreignId, status: 'DONE' },
          { type: 'APPOINTMENT', id: mineId, status: 'DONE' },
        ],
      });
    assert.equal(res.status, 200);
    assert.equal(res.body.updated, 1);
    assert.equal(res.body.failed, 1);
    assert.equal(res.body.results[0].error, 'NOT_FOUND');
    assert.equal(res.body.results[1].ok, true);
  });

  it('more than 50 items — 422', async () => {
    const items = [...Array(51)].map((_, i) => ({
      type: 'APPOINTMENT',
      id: `${String(i).padStart(24, '0')}`,
      status: 'DONE',
    }));
    const res = await request(app)
      .patch('/api/v1/doctors/me/today/status')
      .set(await bearer(doctorX.accessToken))
      .send({ items });
    assert.equal(res.status, 422);
  });

  it('ticket item must be CALLED to become DONE', async () => {
    const { QueueTicket } = await import('../src/modules/tickets/queue-ticket.model.js');
    const ticket = await QueueTicket.create({ clinicId, patientId: doctorX.userId, doctorId: doctorX.doctor._id, day: MONDAY, number: 999, status: 'WAITING', isActive: true, source: 'APP' });
    const res = await request(app)
      .patch('/api/v1/doctors/me/today/status')
      .set(await bearer(doctorX.accessToken))
      .send({ items: [{ type: 'TICKET', id: ticket._id.toString(), status: 'DONE' }] });
    assert.equal(res.status, 200);
    assert.equal(res.body.failed, 1);
    assert.equal(res.body.results[0].error, 'INVALID_TRANSITION');
  });
});

describe('POST /doctors/me/status-batches/:id/undo — R24', () => {
  before(setupDb);
  after(teardownDb);
  useFrozenClock();

  let clinicId: string;
  let doctorX: Awaited<ReturnType<typeof makeDoctor>>;
  let doctorY: Awaited<ReturnType<typeof makeDoctor>>;

  before(async () => {
    const clinic = await seedClinic({ name: 'Undo Clinic' });
    clinicId = clinic._id.toString();
    doctorX = await makeDoctor(clinicId, { fullName: 'Dr Undo X' });
    doctorY = await makeDoctor(clinicId, { fullName: 'Dr Undo Y' });
  });

  it('restores the previous status within 60 s', async () => {
    const patient = await makePatient();
    const { id } = await bookSlot(patient.accessToken, doctorX.doctor._id.toString(), MONDAY, '12:20');
    const batch = await request(app)
      .patch('/api/v1/doctors/me/today/status')
      .set(await bearer(doctorX.accessToken))
      .send({ items: [{ type: 'APPOINTMENT', id, status: 'DONE' }] });

    const undo = await request(app)
      .post(`/api/v1/doctors/me/status-batches/${batch.body.batchId}/undo`)
      .set(await bearer(doctorX.accessToken));
    assert.equal(undo.status, 200);
    assert.equal(undo.body.restored, 1);

    const day = await request(app).get('/api/v1/doctors/me/today').set(await bearer(doctorX.accessToken));
    assert.equal(day.body.data.find((item: any) => item.id === id).status, 'BOOKED');
  });

  it('another doctor cannot undo my batch — 404 (R9)', async () => {
    const patient = await makePatient();
    const { id } = await bookSlot(patient.accessToken, doctorX.doctor._id.toString(), MONDAY, '13:20');
    const batch = await request(app)
      .patch('/api/v1/doctors/me/today/status')
      .set(await bearer(doctorX.accessToken))
      .send({ items: [{ type: 'APPOINTMENT', id, status: 'DONE' }] });

    const res = await request(app)
      .post(`/api/v1/doctors/me/status-batches/${batch.body.batchId}/undo`)
      .set(await bearer(doctorY.accessToken));
    assert.equal(res.status, 404);
  });

  it('undo after 60 s — 409 BATCH_WINDOW_EXPIRED', async () => {
    const patient = await makePatient();
    const { id } = await bookSlot(patient.accessToken, doctorX.doctor._id.toString(), MONDAY, '14:20');
    const batch = await request(app)
      .patch('/api/v1/doctors/me/today/status')
      .set(await bearer(doctorX.accessToken))
      .send({ items: [{ type: 'APPOINTMENT', id, status: 'DONE' }] });

    setClock(new Date('2026-12-07T09:33:00.000Z'));
    const res = await request(app)
      .post(`/api/v1/doctors/me/status-batches/${batch.body.batchId}/undo`)
      .set(await bearer(doctorX.accessToken));
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'BATCH_WINDOW_EXPIRED');
  });

  it('double undo — 409', async () => {
    const patient = await makePatient();
    const { id } = await bookSlot(patient.accessToken, doctorX.doctor._id.toString(), MONDAY, '14:40');
    const batch = await request(app)
      .patch('/api/v1/doctors/me/today/status')
      .set(await bearer(doctorX.accessToken))
      .send({ items: [{ type: 'APPOINTMENT', id, status: 'DONE' }] });
    const undo = await request(app)
      .post(`/api/v1/doctors/me/status-batches/${batch.body.batchId}/undo`)
      .set(await bearer(doctorX.accessToken));
    assert.equal(undo.status, 200);
    const again = await request(app)
      .post(`/api/v1/doctors/me/status-batches/${batch.body.batchId}/undo`)
      .set(await bearer(doctorX.accessToken));
    assert.equal(again.status, 409);
  });
});

describe('GET /doctors/me/history — R25', () => {
  before(setupDb);
  after(teardownDb);
  useFrozenClock();

  let clinicId: string;
  let doctorX: Awaited<ReturnType<typeof makeDoctor>>;

  before(async () => {
    const clinic = await seedClinic({ name: 'History Clinic' });
    clinicId = clinic._id.toString();
    doctorX = await makeDoctor(clinicId, { fullName: 'Dr History X' });
    const patient = await makePatient();

    // One DONE appointment today.
    const { id } = await bookSlot(patient.accessToken, doctorX.doctor._id.toString(), MONDAY, '15:00');
    await request(app)
      .patch('/api/v1/doctors/me/today/status')
      .set(await bearer(doctorX.accessToken))
      .send({ items: [{ type: 'APPOINTMENT', id, status: 'DONE' }] });

    // One NO_SHOW appointment today.
    const { id: noShowId } = await bookSlot(patient.accessToken, doctorX.doctor._id.toString(), MONDAY, '15:40');
    await request(app)
      .patch('/api/v1/doctors/me/today/status')
      .set(await bearer(doctorX.accessToken))
      .send({ items: [{ type: 'APPOINTMENT', id: noShowId, status: 'NO_SHOW' }] });
  });

  it('returns only my DONE/NO_SHOW items in the requested window', async () => {
    const res = await request(app)
      .get(`/api/v1/doctors/me/history?from=${MONDAY}&to=${MONDAY}`)
      .set(await bearer(doctorX.accessToken));
    assert.equal(res.status, 200);
    assert.equal(res.body.data.length, 2);
    assert.deepEqual(
      res.body.data.map((row: any) => row.status).sort(),
      ['DONE', 'NO_SHOW'],
    );
  });

  it('summary counts seen and no-shows (7-day range)', async () => {
    const res = await request(app)
      .get('/api/v1/doctors/me/history/summary?range=7')
      .set(await bearer(doctorX.accessToken));
    assert.equal(res.status, 200);
    assert.equal(res.body.seen, 1);
    assert.equal(res.body.noShows, 1);
    assert.equal(res.body.days, 7);
  });

  it('a 91-day window — 422 PERIOD_TOO_LONG', async () => {
    const res = await request(app)
      .get('/api/v1/doctors/me/history?from=2026-09-01&to=2026-12-01')
      .set(await bearer(doctorX.accessToken));
    assert.equal(res.status, 422);
    assert.equal(res.body.error.code, 'PERIOD_TOO_LONG');
  });

  it('another doctor sees an empty history (R9)', async () => {
    const doctorY = await makeDoctor(clinicId, { fullName: 'Dr History Y' });
    const res = await request(app)
      .get(`/api/v1/doctors/me/history?from=${MONDAY}&to=${MONDAY}`)
      .set(await bearer(doctorY.accessToken));
    assert.equal(res.body.data.length, 0);
  });
});
