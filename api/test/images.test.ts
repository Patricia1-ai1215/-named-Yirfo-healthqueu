import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import request from 'supertest';

import { app, bearer, makePatient, makeStaff, seedClinic, setupDb, teardownDb, useFrozenClock } from './helpers.js';
import { detectImageTypeFromBytes } from '../src/modules/admin/image.service.js';

// R26–R30 — image type validation logic (the S3-dependent happy path is
// documented as requiring real storage credentials).

describe('Image magic-byte validation (R28)', () => {
  before(setupDb);
  after(teardownDb);
  useFrozenClock();

  it('recognises JPEG, PNG and WebP headers, rejects fakes', () => {
    const jpeg = [0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0];
    const webp = [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0, 0, 0, 0];
    const fake = [0x25, 0x50, 0x44, 0x46, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]; // '%PDF'

    assert.equal(detectImageTypeFromBytes(new Uint8Array(jpeg)), 'image/jpeg');
    assert.equal(detectImageTypeFromBytes(new Uint8Array(png)), 'image/png');
    assert.equal(detectImageTypeFromBytes(new Uint8Array(webp)), 'image/webp');
    assert.equal(detectImageTypeFromBytes(new Uint8Array(fake)), null);
  });

  it('images routes refuse non-admins (R26/R30)', async () => {
    const clinic = await seedClinic({ name: 'Img Clinic' });
    const patient = await makePatient();
    const res = await request(app)
      .post(`/api/v1/admin/clinics/${clinic._id}/images/upload-url`)
      .set(await bearer(patient.accessToken))
      .send({ kind: 'COVER', contentType: 'image/jpeg', sizeBytes: 1000 });
    assert.equal(res.status, 403);

    const del = await request(app)
      .delete(`/api/v1/admin/clinics/${clinic._id}/images/LOGO`)
      .set(await bearer(patient.accessToken));
    assert.equal(del.status, 403);
  });
});
