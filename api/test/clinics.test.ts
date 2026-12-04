import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';

import {
  app,
  bearer,
  clearDb,
  registerPatient,
  seedClinic,
  seedDoctor,
  setupDb,
  teardownDb,
} from './helpers.js';

before(setupDb);
after(teardownDb);
beforeEach(clearDb);

const API = '/api/v1/clinics';

async function patientToken(): Promise<string> {
  const session = await registerPatient();
  return session.accessToken;
}

async function seedThreeClinics(): Promise<{ centre: unknown; nord: unknown; other: unknown }> {
  const centre = await seedClinic({ name: 'Clinique Yirfo Centre', city: 'Ouagadougou' });
  const nord = await seedClinic({ name: 'Clinique Yirfo Nord', city: 'Ouahigouya' });
  const other = await seedClinic({ name: 'Dispensaire Kossodo', city: 'Ouagadougou' });
  return { centre, nord, other };
}

describe('GET /api/v1/clinics — US02', () => {
  it('401 without a token (routes require login)', async () => {
    const res = await request(app).get(API);
    assert.equal(res.status, 401);
  });

  it('lists clinics with pagination meta', async () => {
    await seedThreeClinics();
    const res = await request(app).get(API).set(await bearer(await patientToken()));

    assert.equal(res.status, 200);
    assert.equal(res.body.data.length, 3);
    assert.equal(res.body.meta.total, 3);
    assert.equal(res.body.meta.page, 1);
    assert.equal(res.body.meta.limit, 20);
    const first = res.body.data[0];
    assert.ok(first.id);
    assert.equal(first.passwordHash, undefined);
    assert.ok('openingHours' in first);
    assert.equal('address' in first, true);
  });

  it('searches by name with ?q=', async () => {
    await seedThreeClinics();
    const res = await request(app).get(`${API}?q=Yirfo`).set(await bearer(await patientToken()));

    assert.equal(res.status, 200);
    assert.equal(res.body.meta.total, 2);
    for (const clinic of res.body.data) {
      assert.ok(clinic.name.includes('Yirfo'));
    }
  });

  it('filters by city with ?city=', async () => {
    await seedThreeClinics();
    const res = await request(app)
      .get(`${API}?city=Ouahigouya`)
      .set(await bearer(await patientToken()));

    assert.equal(res.status, 200);
    assert.equal(res.body.meta.total, 1);
    assert.equal(res.body.data[0].city, 'Ouahigouya');
  });

  it('paginates: page 2 of a limit=2 list returns what remains', async () => {
    await seedThreeClinics();
    const res = await request(app)
      .get(`${API}?page=2&limit=2`)
      .set(await bearer(await patientToken()));

    assert.equal(res.status, 200);
    assert.equal(res.body.data.length, 1);
    assert.equal(res.body.meta.pages, 2);
  });

  it('rejects limit above the 50 cap with 422 (cahier section 7)', async () => {
    await seedThreeClinics();
    const res = await request(app)
      .get(`${API}?limit=500`)
      .set(await bearer(await patientToken()));
    assert.equal(res.status, 422);
    assert.equal(res.body.error.code, 'VALIDATION_ERROR');
  });

  it('rejects page=0 with 422', async () => {
    await seedThreeClinics();
    const res = await request(app).get(`${API}?page=0`).set(await bearer(await patientToken()));
    assert.equal(res.status, 422);
  });

  it('returns an empty page (not an error) beyond the last page', async () => {
    await seedThreeClinics();
    const res = await request(app)
      .get(`${API}?page=99`)
      .set(await bearer(await patientToken()));
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.data, []);
    assert.equal(res.body.meta.pages, 1);
  });
});

describe('GET /api/v1/clinics/:id', () => {
  it('returns the detail', async () => {
    const clinic = await seedClinic();
    const res = await request(app)
      .get(`${API}/${clinic._id.toString()}`)
      .set(await bearer(await patientToken()));

    assert.equal(res.status, 200);
    assert.equal(res.body.data.id, clinic._id.toString());
    assert.equal(res.body.data.name, 'Clinique Yirfo Centre');
  });

  it('404 for a well-formed but unknown id (existence never revealed per section 5)', async () => {
    const res = await request(app)
      .get(`${API}/${'a'.repeat(24)}`)
      .set(await bearer(await patientToken()));
    assert.equal(res.status, 404);
    assert.equal(res.body.error.code, 'NOT_FOUND');
  });

  it('422 for a malformed id', async () => {
    const res = await request(app).get(`${API}/nope`).set(await bearer(await patientToken()));
    assert.equal(res.status, 422);
  });
});

describe('GET /api/v1/clinics/:id/doctors — US02/US03 groundwork', () => {
  it('lists the doctors of a clinic, sorted by name', async () => {
    const clinic = await seedClinic();
    await seedDoctor(clinic._id.toString(), { fullName: 'Dr B Sawadogo' });
    await seedDoctor(clinic._id.toString(), {
      fullName: 'Dr A Kaboré',
      schedule: [{ weekday: 1, start: '08:00', end: '12:00' }],
    });

    const res = await request(app)
      .get(`${API}/${clinic._id.toString()}/doctors`)
      .set(await bearer(await patientToken()));

    assert.equal(res.status, 200);
    assert.equal(res.body.data.length, 2);
    assert.equal(res.body.data[0].fullName, 'Dr A Kaboré');
    assert.deepEqual(res.body.data[0].schedule, [{ weekday: 1, start: '08:00', end: '12:00' }]);
    assert.equal(res.body.data[0].passwordHash, undefined);
  });

  it('404 when the clinic does not exist', async () => {
    const res = await request(app)
      .get(`${API}/${'b'.repeat(24)}/doctors`)
      .set(await bearer(await patientToken()));
    assert.equal(res.status, 404);
    assert.equal(res.body.error.code, 'NOT_FOUND');
  });

  it('422 for a malformed clinic id', async () => {
    const res = await request(app)
      .get(`${API}/zzz/doctors`)
      .set(await bearer(await patientToken()));
    assert.equal(res.status, 422);
  });
});

describe('Error envelope — cahier section 7', () => {
  it('every error carries { code, message, requestId } and no stack trace', async () => {
    const res = await request(app).get(`${API}/nope`).set(await bearer(await patientToken()));
    const body = res.body.error;
    assert.equal(typeof body.code, 'string');
    assert.equal(typeof body.message, 'string');
    assert.equal(typeof body.requestId, 'string');
    assert.equal(body.stack, undefined);
  });
});
