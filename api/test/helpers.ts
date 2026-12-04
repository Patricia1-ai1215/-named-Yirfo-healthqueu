import argon2 from 'argon2';
import assert from 'node:assert/strict';
import { afterEach, beforeEach } from 'node:test';
import { MongoMemoryServer } from 'mongodb-memory-server';
import mongoose from 'mongoose';
import request from 'supertest';

import { createApp } from '../src/app.js';
import { User } from '../src/modules/auth/user.model.js';
import { Clinic } from '../src/modules/clinics/clinic.model.js';
import { Doctor, type IScheduleSlot } from '../src/modules/doctors/doctor.model.js';
import { Appointment } from '../src/modules/appointments/appointment.model.js';
import { Counter, QueueTicket } from '../src/modules/tickets/queue-ticket.model.js';
import { setClock, weekdayOfDate } from '../src/shared/clock.js';

// Test database: a disposable in-memory Mongo, or MONGODB_URI_TEST when the
// CI provides a real service (cahier section 13).
let mongod: MongoMemoryServer | null = null;

export async function setupDb(): Promise<void> {
  const uri = process.env.MONGODB_URI_TEST;
  if (uri) {
    await mongoose.connect(uri, { dbName: `yirfo-test-${Date.now()}` });
  } else {
    mongod = await MongoMemoryServer.create();
    await mongoose.connect(mongod.getUri('yirfo-test'));
  }
}

export async function teardownDb(): Promise<void> {
  await mongoose.disconnect();
  if (mongod) {
    await mongod.stop();
    mongod = null;
  }
}

export async function clearDb(): Promise<void> {
  const collections = mongoose.connection.collections;
  await Promise.all(Object.values(collections).map((collection) => collection.deleteMany({})));
}

export const app = createApp();

export const STRONG_PASSWORD = 'Passw0rd!23';
export const WRONG_PASSWORD = 'NopeNope1!';

let seq = 0;
export function uniqueEmail(prefix = 'user'): string {
  return `${prefix}-${Date.now()}-${++seq}@test.dev`;
}

export interface RegisterBody {
  user: { id: string; email: string; name: string; role: string; [key: string]: unknown };
  accessToken: string;
  refreshToken: string;
}

export async function registerPatient(name = 'Awa Kaboré'): Promise<RegisterBody> {
  const res = await request(app)
    .post('/api/v1/auth/register')
    .send({ name, email: uniqueEmail('patient'), password: STRONG_PASSWORD });
  assert.equal(res.status, 201);
  return res.body as RegisterBody;
}

export async function bearer(token: string): Promise<{ Authorization: string }> {
  return { Authorization: `Bearer ${token}` };
}

// ---------------- Deterministic clock (R7/R8 tests) ----------------

/** A Monday, 07:30 in Ouagadougou (UTC+0, no DST) — early enough to book morning slots. */
export const MONDAY = '2026-12-07';
export const TEST_NOW = new Date('2026-12-07T07:30:00.000Z');
assert.equal(weekdayOfDate(MONDAY), 1, 'MONDAY fixture must be a Monday');
export { setClock };

/** Freeze the clock before each test, unfreeze after — call in hooks. */
export function useFrozenClock(): void {
  beforeEach(() => setClock(TEST_NOW));
  afterEach(() => setClock(null));
}

// ---------------- Fixtures ----------------

export const OPEN_ALL_WEEK = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, open: '00:00', close: '23:59' }));

export async function seedClinic(overrides: Partial<{
  name: string;
  city: string;
  openingHours: { weekday: number; open: string; close: string }[];
  timezone: string;
}> = {}) {
  return Clinic.create({
    name: overrides.name ?? 'Clinique Yirfo Centre',
    address: 'Avenue Kwame Nkrumah',
    city: overrides.city ?? 'Ouagadougou',
    openingHours: overrides.openingHours ?? OPEN_ALL_WEEK,
    timezone: overrides.timezone ?? 'Africa/Ouagadougou',
  });
}

/** Doctor schedule 07:00–19:00 every day by default — slots exist all week. */
export async function seedDoctor(clinicId: string, overrides: Partial<{
  fullName: string;
  slotMinutes: number;
  schedule: IScheduleSlot[];
}> = {}) {
  return Doctor.create({
    clinicId,
    fullName: overrides.fullName ?? 'Dr Joseph Kaboré',
    speciality: 'Médecine générale',
    slotMinutes: overrides.slotMinutes ?? 20,
    schedule:
      overrides.schedule ??
      [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, start: '07:00', end: '19:00' })),
  });
}

export async function createUserDirect(
  role: 'PATIENT' | 'RECEPTIONIST' | 'DOCTOR' | 'ADMIN',
  overrides: Record<string, unknown> = {},
) {
  return User.create({
    name: 'Test User',
    email: uniqueEmail(role.toLowerCase()),
    passwordHash: await argon2.hash(STRONG_PASSWORD, { type: argon2.argon2id }),
    role,
    ...overrides,
  });
}

export interface Session {
  userId: string;
  accessToken: string;
  refreshToken: string;
}

/** Creates a staff user directly in the DB then logs in through the API. */
export async function makeStaff(
  role: 'RECEPTIONIST' | 'DOCTOR' | 'ADMIN',
  overrides: Record<string, unknown> = {},
): Promise<Session & { email: string }> {
  const user = await createUserDirect(role, overrides);
  const res = await request(app)
    .post('/api/v1/auth/login')
    .send({ email: user.email, password: STRONG_PASSWORD });
  assert.equal(res.status, 200, `staff login failed for ${role}`);
  return { userId: res.body.user.id, email: user.email, accessToken: res.body.accessToken, refreshToken: res.body.refreshToken };
}

export async function makePatient(): Promise<Session> {
  const body = await registerPatient();
  return { userId: body.user.id, accessToken: body.accessToken, refreshToken: body.refreshToken };
}

/** DOCTOR with a linked profile (so /doctors/me/* works, R9). */
export async function makeDoctor(clinicId: string, doctorOverrides: Partial<Parameters<typeof seedDoctor>[1]> = {}) {
  const doctor = await seedDoctor(clinicId, doctorOverrides);
  const session = await makeStaff('DOCTOR', { clinicId, doctorId: doctor._id });
  await Doctor.findByIdAndUpdate(doctor._id, { userId: session.userId }); // mirror seed.ts linkage
  return { doctor, ...session };
}

export async function bookSlot(
  patientToken: string,
  doctorId: string,
  date: string,
  startTime: string,
): Promise<{ id: string; status: number; body: any }> {
  const res = await request(app)
    .post('/api/v1/appointments')
    .set(await bearer(patientToken))
    .send({ doctorId, date, startTime });
  return { id: res.body?.data?.id, status: res.status, body: res.body };
}

/** Direct DB cleanup for suites that need a pristine state per test. */
export async function wipeQueueData(): Promise<void> {
  await Promise.all([
    Appointment.deleteMany({}),
    QueueTicket.deleteMany({}),
    Counter.deleteMany({}),
  ]);
}
