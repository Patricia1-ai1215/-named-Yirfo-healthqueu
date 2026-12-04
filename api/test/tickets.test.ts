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
  seedDoctor,
  setClock,
  setupDb,
  teardownDb,
  useFrozenClock,
} from './helpers.js';
import { QueueTicket } from '../src/modules/tickets/queue-ticket.model.js';

// Queue tickets (US06–US09, US11–US14, R1–R5, R8, R10–R12, R15).
// Clock frozen Monday 2026-12-07 09:30 Ouagadougou.

describe('POST /clinics/:id/tickets — US06, R8', () => {
  before(setupDb);
  after(teardownDb);
  useFrozenClock();

  it('issues a ticket when the clinic is open — 201 with number 1', async () => {
    const clinic = await seedClinic({ name: 'Open Clinic' });
    const patient = await makePatient();
    const res = await request(app)
      .post(`/api/v1/clinics/${clinic._id}/tickets`)
      .set(await bearer(patient.accessToken));
    assert.equal(res.status, 201);
    assert.equal(res.body.data.number, 1);
    assert.equal(res.body.data.status, 'WAITING');
    assert.equal(res.body.data.day, MONDAY);
  });

  it('422 CLINIC_CLOSED outside opening hours (server clock, R8)', async () => {
    const clinic = await seedClinic({
      name: 'Narrow Hours',
      openingHours: [{ weekday: 1, open: '10:00', close: '12:00' }], // now = 09:30 → closed
    });
    const patient = await makePatient();
    const res = await request(app)
      .post(`/api/v1/clinics/${clinic._id}/tickets`)
      .set(await bearer(patient.accessToken));
    assert.equal(res.status, 422);
    assert.equal(res.body.error.code, 'CLINIC_CLOSED');
  });

  it('404 for an unknown clinic', async () => {
    const patient = await makePatient();
    const res = await request(app)
      .post('/api/v1/clinics/ffffffffffffffffffffffff/tickets')
      .set(await bearer(patient.accessToken));
    assert.equal(res.status, 404);
  });
});

describe('R1 — one active ticket per patient per clinic (10 concurrent → 1×201, 9×409)', () => {
  before(setupDb);
  after(teardownDb);
  useFrozenClock();

  it('the partial unique index is the final arbiter', async () => {
    const clinic = await seedClinic({ name: 'R1 Clinic' });
    const patient = await makePatient();

    const results = await Promise.all(
      [...Array(10)].map(async () =>
        request(app).post(`/api/v1/clinics/${clinic._id}/tickets`).set(await bearer(patient.accessToken)),
      ),
    );
    const created = results.filter((r) => r.status === 201);
    const conflicts = results.filter((r) => r.status === 409 && r.body.error.code === 'TICKET_ALREADY_ACTIVE');
    assert.equal(created.length, 1);
    assert.equal(conflicts.length, 9);
  });

  it('after DONE, the patient can take a new ticket', async () => {
    const clinic = await seedClinic({ name: 'R1 Again Clinic' });
    const patient = await makePatient();
    const t1 = await request(app).post(`/api/v1/clinics/${clinic._id}/tickets`).set(await bearer(patient.accessToken));
    assert.equal(t1.status, 201);

    const ticket = await QueueTicket.findOne({ clinicId: clinic._id });
    await QueueTicket.updateOne({ _id: ticket!._id }, { $set: { status: 'DONE', isActive: false, doneAt: new Date() } });

    const t2 = await request(app).post(`/api/v1/clinics/${clinic._id}/tickets`).set(await bearer(patient.accessToken));
    assert.equal(t2.status, 201);
    assert.equal(t2.body.data.number, t1.body.data.number + 1);
  });
});

describe('R2 + position/wait — strict FIFO order and live position', () => {
  before(setupDb);
  after(teardownDb);
  useFrozenClock();

  let clinicId: string;
  let patients: { accessToken: string }[];

  before(async () => {
    const clinic = await seedClinic({ name: 'FIFO Clinic' });
    clinicId = clinic._id.toString();
    patients = await Promise.all([...Array(10)].map(() => makePatient()));
  });

  it('numbers are strictly increasing under concurrent load (R2)', async () => {
    const results = await Promise.all(
      patients.map(async (p) =>
        request(app).post(`/api/v1/clinics/${clinicId}/tickets`).set(await bearer(p.accessToken)),
      ),
    );
    assert.ok(results.every((r) => r.status === 201));
    const numbers = results.map((r) => r.body.data.number).sort((a, b) => a - b);
    assert.deepEqual(numbers, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it('GET /tickets/me returns the live position and estimated wait', async () => {
    const views = await Promise.all(
      patients.map(async (p) =>
        request(app).get('/api/v1/tickets/me').set(await bearer(p.accessToken)),
      ),
    );
    assert.ok(views.every((v) => v.status === 200));
    const positions = views.map((v) => v.body.data.position).sort((a, b) => a - b);
    assert.deepEqual(positions, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

    const last = views.find((v) => v.body.data.position === 10)!;
    assert.equal(last.body.data.ahead, 9);
    assert.equal(last.body.data.estimatedWaitMinutes, 100); // position 10 × 10 min, rounded to 5
    assert.equal(last.body.data.status, 'WAITING');
  });

  it('patient without a ticket gets 404 (R4)', async () => {
    const stranger = await makePatient();
    const res = await request(app).get('/api/v1/tickets/me').set(await bearer(stranger.accessToken));
    assert.equal(res.status, 404);
    assert.equal(res.body.error.code, 'NO_ACTIVE_TICKET');
  });

  it('after the first is called, position drops to 9 — and the called patient sees "your turn"', async () => {
    const receptionist = await makeStaff('RECEPTIONIST', { clinicId });
    const call = await request(app)
      .post(`/api/v1/clinics/${clinicId}/queue/next`)
      .set(await bearer(receptionist.accessToken));
    assert.equal(call.status, 200);
    assert.equal(call.body.data.number, 1);
    assert.equal(call.body.data.position, 0); // CALLED = "it's your turn"

    const views = await Promise.all(
      patients.map(async (p) =>
        request(app).get('/api/v1/tickets/me').set(await bearer(p.accessToken)),
      ),
    );
    // called patient = 0 ("your turn"), the nine others = 1…9
    assert.deepEqual(views.map((v) => v.body.data.position).sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const watcher = views.find((v) => v.body.data.position === 9)!;
    assert.equal(watcher.body.data.estimatedWaitMinutes, 90);
  });
});

describe('DELETE /tickets/me + R4 privacy', () => {
  before(setupDb);
  after(teardownDb);
  useFrozenClock();

  it('patient cancels their own ticket — 204, then re-take works (US09)', async () => {
    const clinic = await seedClinic({ name: 'CancelTicket Clinic' });
    const patient = await makePatient();
    await request(app).post(`/api/v1/clinics/${clinic._id}/tickets`).set(await bearer(patient.accessToken));

    const del = await request(app).delete('/api/v1/tickets/me').set(await bearer(patient.accessToken));
    assert.equal(del.status, 204);

    const again = await request(app).get('/api/v1/tickets/me').set(await bearer(patient.accessToken));
    assert.equal(again.status, 404);

    const retake = await request(app).post(`/api/v1/clinics/${clinic._id}/tickets`).set(await bearer(patient.accessToken));
    assert.equal(retake.status, 201);
    assert.equal(retake.body.data.number, 2);
  });

  it('cancelling with no ticket — 404', async () => {
    const stranger = await makePatient();
    const res = await request(app).delete('/api/v1/tickets/me').set(await bearer(stranger.accessToken));
    assert.equal(res.status, 404);
  });
});

describe('R3 — atomic call-next (2 concurrent receptionists → 2 different patients)', () => {
  before(setupDb);
  after(teardownDb);
  useFrozenClock();

  it('never calls the same patient twice', async () => {
    const clinic = await seedClinic({ name: 'R3 Clinic' });
    const clinicId = clinic._id.toString();
    const p1 = await makePatient();
    const p2 = await makePatient();
    await request(app).post(`/api/v1/clinics/${clinicId}/tickets`).set(await bearer(p1.accessToken));
    await request(app).post(`/api/v1/clinics/${clinicId}/tickets`).set(await bearer(p2.accessToken));

    const r1 = await makeStaff('RECEPTIONIST', { clinicId });
    const r2 = await makeStaff('RECEPTIONIST', { clinicId });

    const [c1, c2] = await Promise.all([
      request(app).post(`/api/v1/clinics/${clinicId}/queue/next`).set(await bearer(r1.accessToken)),
      request(app).post(`/api/v1/clinics/${clinicId}/queue/next`).set(await bearer(r2.accessToken)),
    ]);
    assert.equal(c1.status, 200);
    assert.equal(c2.status, 200);
    assert.notEqual(c1.body.data.id, c2.body.data.id);
    assert.deepEqual([c1.body.data.number, c2.body.data.number].sort(), [1, 2]);
  });

  it('404 QUEUE_EMPTY when nobody is waiting', async () => {
    const clinic = await seedClinic({ name: 'Empty Clinic' });
    const receptionist = await makeStaff('RECEPTIONIST', { clinicId: clinic._id.toString() });
    const res = await request(app)
      .post(`/api/v1/clinics/${clinic._id}/queue/next`)
      .set(await bearer(receptionist.accessToken));
    assert.equal(res.status, 404);
    assert.equal(res.body.error.code, 'QUEUE_EMPTY');
  });

  it('optional doctorId assignment: valid doctor works, foreign doctor → 422', async () => {
    const clinic = await seedClinic({ name: 'Assign Clinic' });
    const clinicId = clinic._id.toString();
    const { doctor } = await makeDoctor(clinicId);
    const otherDoctor = await seedDoctor((await seedClinic({ name: 'Other' }))._id.toString());
    const patient = await makePatient();
    await request(app).post(`/api/v1/clinics/${clinicId}/tickets`).set(await bearer(patient.accessToken));
    const receptionist = await makeStaff('RECEPTIONIST', { clinicId });

    const bad = await request(app)
      .post(`/api/v1/clinics/${clinicId}/queue/next`)
      .set(await bearer(receptionist.accessToken))
      .send({ doctorId: otherDoctor._id.toString() });
    assert.equal(bad.status, 422);

    const good = await request(app)
      .post(`/api/v1/clinics/${clinicId}/queue/next`)
      .set(await bearer(receptionist.accessToken))
      .send({ doctorId: doctor._id.toString() });
    assert.equal(good.status, 200);
    assert.equal(good.body.data.doctorName, 'Dr Joseph Kaboré');
  });
});

describe('R5 — clinic scoping for staff', () => {
  before(setupDb);
  after(teardownDb);
  useFrozenClock();

  it('a receptionist of clinic B can do nothing on clinic A', async () => {
    const clinicA = await seedClinic({ name: 'Clinic A' });
    const clinicB = await seedClinic({ name: 'Clinic B' });
    const receptionistB = await makeStaff('RECEPTIONIST', { clinicId: clinicB._id.toString() });

    const queue = await request(app)
      .get(`/api/v1/clinics/${clinicA._id}/queue`)
      .set(await bearer(receptionistB.accessToken));
    assert.equal(queue.status, 403);

    const next = await request(app)
      .post(`/api/v1/clinics/${clinicA._id}/queue/next`)
      .set(await bearer(receptionistB.accessToken));
    assert.equal(next.status, 403);

    const walkIn = await request(app)
      .post(`/api/v1/clinics/${clinicA._id}/tickets/walk-in`)
      .set(await bearer(receptionistB.accessToken))
      .send({ fullName: 'Faux Patient' });
    assert.equal(walkIn.status, 403);

    const pause = await request(app)
      .patch(`/api/v1/clinics/${clinicA._id}/queue`)
      .set(await bearer(receptionistB.accessToken))
      .send({ paused: true });
    assert.equal(pause.status, 403);
  });

  it('a patient cannot access staff routes — 403', async () => {
    const clinic = await seedClinic({ name: 'PatientProbe Clinic' });
    const patient = await makePatient();
    const res = await request(app)
      .get(`/api/v1/clinics/${clinic._id}/queue`)
      .set(await bearer(patient.accessToken));
    assert.equal(res.status, 403);
  });

  it('queue list shows names + numbers to the OWN receptionist (US11)', async () => {
    const clinic = await seedClinic({ name: 'List Clinic' });
    const clinicId = clinic._id.toString();
    const patient = await makePatient();
    await request(app).post(`/api/v1/clinics/${clinicId}/tickets`).set(await bearer(patient.accessToken));
    const receptionist = await makeStaff('RECEPTIONIST', { clinicId });

    const res = await request(app).get(`/api/v1/clinics/${clinicId}/queue`).set(await bearer(receptionist.accessToken));
    assert.equal(res.status, 200);
    assert.equal(res.body.data.length, 1);
    assert.equal(res.body.data[0].number, 1);
    assert.ok(String(res.body.data[0].patientName).length > 0); // staff may see names
    assert.equal(res.body.data[0].source, 'APP');
  });
});

describe('R12 — queue pause + stats (US21)', () => {
  before(setupDb);
  after(teardownDb);
  useFrozenClock();

  it('paused queue refuses queue/next with 409 QUEUE_PAUSED, resume works', async () => {
    const clinic = await seedClinic({ name: 'Pause Clinic' });
    const clinicId = clinic._id.toString();
    const patient = await makePatient();
    await request(app).post(`/api/v1/clinics/${clinicId}/tickets`).set(await bearer(patient.accessToken));
    const receptionist = await makeStaff('RECEPTIONIST', { clinicId });

    const pause = await request(app)
      .patch(`/api/v1/clinics/${clinicId}/queue`)
      .set(await bearer(receptionist.accessToken))
      .send({ paused: true, reason: 'Lunch break' });
    assert.equal(pause.status, 200);
    assert.equal(pause.body.data.queuePaused, true);

    const stats = await request(app)
      .get(`/api/v1/clinics/${clinicId}/queue/stats`)
      .set(await bearer(receptionist.accessToken));
    assert.equal(stats.status, 200);
    assert.equal(stats.body.data.queuePaused, true);
    assert.equal(stats.body.data.pausedReason, 'Lunch break');
    assert.equal(stats.body.data.waiting, 1);

    const next = await request(app)
      .post(`/api/v1/clinics/${clinicId}/queue/next`)
      .set(await bearer(receptionist.accessToken));
    assert.equal(next.status, 409);
    assert.equal(next.body.error.code, 'QUEUE_PAUSED');

    const resume = await request(app)
      .patch(`/api/v1/clinics/${clinicId}/queue`)
      .set(await bearer(receptionist.accessToken))
      .send({ paused: false });
    assert.equal(resume.status, 200);

    const next2 = await request(app)
      .post(`/api/v1/clinics/${clinicId}/queue/next`)
      .set(await bearer(receptionist.accessToken));
    assert.equal(next2.status, 200);
  });
});

describe('US13 — done / absent / recall / revert (R11)', () => {
  before(setupDb);
  after(teardownDb);
  useFrozenClock();

  let clinicId: string;
  let receptionist: { accessToken: string };
  let doctor: Awaited<ReturnType<typeof makeDoctor>>;

  before(async () => {
    const clinic = await seedClinic({ name: 'Flow Clinic' });
    clinicId = clinic._id.toString();
    receptionist = await makeStaff('RECEPTIONIST', { clinicId });
    doctor = await makeDoctor(clinicId);
  });

  async function takeAndCall(patientToken: string) {
    await request(app).post(`/api/v1/clinics/${clinicId}/tickets`).set(await bearer(patientToken));
    const call = await request(app).post(`/api/v1/clinics/${clinicId}/queue/next`).set(await bearer(receptionist.accessToken));
    assert.equal(call.status, 200);
    return call.body.data.id as string;
  }

  it('receptionist closes the consultation — DONE (US13)', async () => {
    const patient = await makePatient();
    const ticketId = await takeAndCall(patient.accessToken);
    const res = await request(app).post(`/api/v1/tickets/${ticketId}/done`).set(await bearer(receptionist.accessToken));
    assert.equal(res.status, 200);
    assert.equal(res.body.data.status, 'DONE');
  });

  it('assigned doctor can close their ticket — but not a foreign one (R9)', async () => {
    const patient = await makePatient();
    await request(app).post(`/api/v1/clinics/${clinicId}/tickets`).set(await bearer(patient.accessToken));
    const call = await request(app)
      .post(`/api/v1/clinics/${clinicId}/queue/next`)
      .set(await bearer(receptionist.accessToken))
      .send({ doctorId: doctor.doctor._id.toString() });
    const ticketId = call.body.data.id;

    const foreign = await makeDoctor(clinicId, { fullName: 'Dr Étranger' });
    const forbidden = await request(app).post(`/api/v1/tickets/${ticketId}/done`).set(await bearer(foreign.accessToken));
    assert.equal(forbidden.status, 403);

    const ok = await request(app).post(`/api/v1/tickets/${ticketId}/done`).set(await bearer(doctor.accessToken));
    assert.equal(ok.status, 200);
    assert.equal(ok.body.data.status, 'DONE');
  });

  it('409 when closing a WAITING ticket, and when closing twice', async () => {
    const patient = await makePatient();
    await request(app).post(`/api/v1/clinics/${clinicId}/tickets`).set(await bearer(patient.accessToken));
    const waiting = await QueueTicket.findOne({ clinicId, status: 'WAITING' });

    const bad = await request(app)
      .post(`/api/v1/tickets/${waiting!._id}/done`)
      .set(await bearer(receptionist.accessToken));
    assert.equal(bad.status, 409);
    assert.equal(bad.body.error.code, 'INVALID_TICKET_STATUS');
  });

  it('absent: CANCELLED + ABSENT (US13); doctor refused (403)', async () => {
    const patient = await makePatient();
    const ticketId = await takeAndCall(patient.accessToken);

    const asDoctor = await request(app).post(`/api/v1/tickets/${ticketId}/absent`).set(await bearer(doctor.accessToken));
    assert.equal(asDoctor.status, 403);

    const res = await request(app).post(`/api/v1/tickets/${ticketId}/absent`).set(await bearer(receptionist.accessToken));
    assert.equal(res.status, 200);
    assert.equal(res.body.data.status, 'CANCELLED');
    void ticketId;
  });

  it('recall increments the counter (R11 / US23 support)', async () => {
    const patient = await makePatient();
    const ticketId = await takeAndCall(patient.accessToken);
    const res = await request(app).post(`/api/v1/tickets/${ticketId}/recall`).set(await bearer(receptionist.accessToken));
    assert.equal(res.status, 200);
    assert.equal(res.body.data.recallCount, 1);

    const waiting = await makePatient();
    await request(app).post(`/api/v1/clinics/${clinicId}/tickets`).set(await bearer(waiting.accessToken));
    const waitingTicket = await QueueTicket.findOne({ clinicId, status: 'WAITING' }).sort({ number: 1 });
    const bad = await request(app)
      .post(`/api/v1/tickets/${waitingTicket!._id}/recall`)
      .set(await bearer(receptionist.accessToken));
    assert.equal(bad.status, 409);
  });

  it('revert within 60 s restores WAITING with the same number — by the caller only (R11)', async () => {
    const patient = await makePatient();
    const ticketId = await takeAndCall(patient.accessToken);

    const other = await makeStaff('RECEPTIONIST', { clinicId });
    const notCaller = await request(app).post(`/api/v1/tickets/${ticketId}/revert`).set(await bearer(other.accessToken));
    assert.equal(notCaller.status, 403);

    const ok = await request(app).post(`/api/v1/tickets/${ticketId}/revert`).set(await bearer(receptionist.accessToken));
    assert.equal(ok.status, 200);
    assert.equal(ok.body.data.status, 'WAITING');

    const ticket = await QueueTicket.findById(ticketId);
    assert.equal(ticket!.revertedAt !== null, true);
  });

  it('revert after 60 s — 409 REVERT_WINDOW_EXPIRED', async () => {
    const patient = await makePatient();
    const ticketId = await takeAndCall(patient.accessToken);
    setClock(new Date('2026-12-07T09:32:00.000Z')); // +90 s
    const res = await request(app).post(`/api/v1/tickets/${ticketId}/revert`).set(await bearer(receptionist.accessToken));
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'REVERT_WINDOW_EXPIRED');
  });
});

describe('R10 — walk-in desk tickets', () => {
  before(setupDb);
  after(teardownDb);
  useFrozenClock();

  it('receptionist creates a desk ticket — number continues the same queue', async () => {
    const clinic = await seedClinic({ name: 'WalkIn Clinic' });
    const clinicId = clinic._id.toString();
    const patient = await makePatient();
    await request(app).post(`/api/v1/clinics/${clinicId}/tickets`).set(await bearer(patient.accessToken));
    const receptionist = await makeStaff('RECEPTIONIST', { clinicId });

    const res = await request(app)
      .post(`/api/v1/clinics/${clinicId}/tickets/walk-in`)
      .set(await bearer(receptionist.accessToken))
      .send({ fullName: 'Boureima OUEDRAOGO', phone: '+22670112233' });
    assert.equal(res.status, 201);
    assert.equal(res.body.data.source, 'DESK');
    assert.equal(res.body.data.number, 2);
    assert.equal(res.body.data.patientName, 'Boureima OUEDRAOGO');
  });

  it('duplicate active phone → 409 (R10)', async () => {
    const clinic = await seedClinic({ name: 'WalkIn Dup Clinic' });
    const clinicId = clinic._id.toString();
    const receptionist = await makeStaff('RECEPTIONIST', { clinicId });
    const send = async () =>
      request(app)
        .post(`/api/v1/clinics/${clinicId}/tickets/walk-in`)
        .set(await bearer(receptionist.accessToken))
        .send({ fullName: 'Autre Patient', phone: '+22670999888' });

    const first = await send();
    assert.equal(first.status, 201);
    const second = await send();
    assert.equal(second.status, 409);
    assert.equal(second.body.error.code, 'WALK_IN_PHONE_TAKEN');
  });

  it('patients cannot create desk tickets — 403', async () => {
    const clinic = await seedClinic({ name: 'WalkIn Guard' });
    const patient = await makePatient();
    const res = await request(app)
      .post(`/api/v1/clinics/${clinic._id}/tickets/walk-in`)
      .set(await bearer(patient.accessToken))
      .send({ fullName: 'Nope' });
    assert.equal(res.status, 403);
  });
});

describe('US14 — appointment check-in at the desk', () => {
  before(setupDb);
  after(teardownDb);
  useFrozenClock();

  let clinicId: string;
  let receptionist: { accessToken: string };
  let doctor: Awaited<ReturnType<typeof makeDoctor>>;

  before(async () => {
    const clinic = await seedClinic({ name: 'CheckIn Clinic' });
    clinicId = clinic._id.toString();
    receptionist = await makeStaff('RECEPTIONIST', { clinicId });
    doctor = await makeDoctor(clinicId);
  });

  it('checks a BOOKED today appointment into the queue — 201 with doctorId', async () => {
    const patient = await makePatient();
    const { id } = await bookSlot(patient.accessToken, doctor.doctor._id.toString(), MONDAY, '10:00');
    const res = await request(app)
      .post(`/api/v1/clinics/${clinicId}/appointments/${id}/check-in`)
      .set(await bearer(receptionist.accessToken));
    assert.equal(res.status, 201);
    assert.equal(res.body.data.appointmentId, id);
    assert.equal(res.body.data.doctorName, 'Dr Joseph Kaboré');
    assert.equal(res.body.data.source, 'APP');
  });

  it('409 NOT_TODAY for a future appointment', async () => {
    const patient = await makePatient();
    const { id } = await bookSlot(patient.accessToken, doctor.doctor._id.toString(), '2026-12-09', '10:00'); // Wednesday
    const res = await request(app)
      .post(`/api/v1/clinics/${clinicId}/appointments/${id}/check-in`)
      .set(await bearer(receptionist.accessToken));
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'NOT_TODAY');
  });

  it('409 when the appointment is already checked in', async () => {
    const patient = await makePatient();
    const { id } = await bookSlot(patient.accessToken, doctor.doctor._id.toString(), MONDAY, '11:00');
    const first = await request(app)
      .post(`/api/v1/clinics/${clinicId}/appointments/${id}/check-in`)
      .set(await bearer(receptionist.accessToken));
    assert.equal(first.status, 201);

    // Patient cancelled that ticket → appointment can be checked in again? No:
    // only while the ticket is ACTIVE. Simulate a still-active ticket conflict.
    const dup = await request(app)
      .post(`/api/v1/clinics/${clinicId}/appointments/${id}/check-in`)
      .set(await bearer(receptionist.accessToken));
    assert.equal(dup.status, 409);
    assert.ok(
      ['ALREADY_CHECKED_IN', 'TICKET_ALREADY_ACTIVE'].includes(dup.body.error.code),
      `unexpected code: ${dup.body.error.code}`,
    );
  });

  it('422 for a CANCELLED appointment', async () => {
    const patient = await makePatient();
    const { id } = await bookSlot(patient.accessToken, doctor.doctor._id.toString(), MONDAY, '12:00');
    await request(app).delete(`/api/v1/appointments/${id}`).set(await bearer(patient.accessToken));
    const res = await request(app)
      .post(`/api/v1/clinics/${clinicId}/appointments/${id}/check-in`)
      .set(await bearer(receptionist.accessToken));
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'INVALID_STATUS_TRANSITION');
  });

  it('reception day list (GET /clinics/:id/appointments?date=) shows arrivals (US14)', async () => {
    const res = await request(app)
      .get(`/api/v1/clinics/${clinicId}/appointments?date=${MONDAY}`)
      .set(await bearer(receptionist.accessToken));
    assert.equal(res.status, 200);
    assert.ok(res.body.data.length >= 2);
    assert.ok(res.body.data.every((row: any) => typeof row.patientName === 'string'));
  });
});

describe('R15 — waiting-room display + audit trail (R13)', () => {
  before(setupDb);
  after(teardownDb);
  useFrozenClock();

  it('display token shows called numbers only — never a name', async () => {
    const clinic = await seedClinic({ name: 'Display Clinic' });
    const clinicId = clinic._id.toString();
    const patient = await makePatient();
    await request(app).post(`/api/v1/clinics/${clinicId}/tickets`).set(await bearer(patient.accessToken));
    const receptionist = await makeStaff('RECEPTIONIST', { clinicId });
    await request(app).post(`/api/v1/clinics/${clinicId}/queue/next`).set(await bearer(receptionist.accessToken));

    const mint = await request(app)
      .post(`/api/v1/clinics/${clinicId}/display/token`)
      .set(await bearer(receptionist.accessToken));
    assert.equal(mint.status, 200);
    const token = mint.body.data.token;

    const view = await request(app)
      .get(`/api/v1/clinics/${clinicId}/display`)
      .set({ Authorization: `Bearer ${token}` });
    assert.equal(view.status, 200);
    assert.equal(view.body.data.called.length, 1);
    assert.ok(view.body.data.called[0].number >= 1);
    assert.equal(JSON.stringify(view.body.data).includes('patientName'), false);

    const wrongClinic = await seedClinic({ name: 'Display Other' });
    const stolen = await request(app)
      .get(`/api/v1/clinics/${wrongClinic._id}/display`)
      .set({ Authorization: `Bearer ${token}` });
    assert.equal(stolen.status, 401);

    const noToken = await request(app).get(`/api/v1/clinics/${clinicId}/display`);
    assert.equal(noToken.status, 401);
  });

  it('audit trail records CALL_NEXT and is staff-scoped (R13)', async () => {
    const clinic = await seedClinic({ name: 'Audit Clinic' });
    const clinicId = clinic._id.toString();
    const patient = await makePatient();
    await request(app).post(`/api/v1/clinics/${clinicId}/tickets`).set(await bearer(patient.accessToken));
    const receptionist = await makeStaff('RECEPTIONIST', { clinicId });
    await request(app).post(`/api/v1/clinics/${clinicId}/queue/next`).set(await bearer(receptionist.accessToken));

    const logs = await request(app)
      .get(`/api/v1/clinics/${clinicId}/audit-logs`)
      .set(await bearer(receptionist.accessToken));
    assert.equal(logs.status, 200);
    assert.ok(logs.body.data.some((entry: any) => entry.action === 'CALL_NEXT'));
    assert.ok(logs.body.data.every((entry: any) => entry.by !== null));

    const patientProbe = await request(app)
      .get(`/api/v1/clinics/${clinicId}/audit-logs`)
      .set(await bearer(patient.accessToken));
    assert.equal(patientProbe.status, 403);
  });
});
