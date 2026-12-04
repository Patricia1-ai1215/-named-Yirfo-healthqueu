/**
 * End-to-end smoke test — boots the REAL server on a REAL MongoDB
 * (in-memory instance), runs the seed, then executes a full multi-role
 * scenario over HTTP. This is the "everything is working" proof.
 *
 *   npm run smoke   (or: node --import=tsx scripts/smoke.e2e.ts)
 */
import { spawn } from 'node:child_process';

const runSeed = (uri: string) =>
  new Promise<number>((resolve, reject) => {
    const child = spawn('node', ['--import=tsx', 'src/scripts/seed.ts'], {
      env: { ...process.env, MONGODB_URI: uri },
      stdio: 'inherit',
    });
    child.on('exit', (code) => (code === 0 ? resolve(0) : reject(new Error(`seed exited ${code}`))));
    child.on('error', reject);
  });
import { MongoMemoryServer } from 'mongodb-memory-server';

process.env.NODE_ENV = 'test';
process.env.JWT_ACCESS_SECRET = 'smoke-test-secret-0123456789abcdef0123456789';
process.env.LOG_LEVEL = 'warn';

const mongod = await MongoMemoryServer.create();
const uri = mongod.getUri('yirfo-smoke');

// Run the REAL seed script exactly as documented (`npm run seed`).
await runSeed(uri);

process.env.MONGODB_URI = uri; // env schema validates at first import
const { connectDb } = await import('../src/config/db.js');
await connectDb(uri);

const { createApp } = await import('../src/app.js');
const app = createApp();
const server = app.listen(0);
const base = `http://127.0.0.1:${(server.address() as any).port}/api/v1`;

let failures = 0;
const ok = (label: string, cond: boolean, extra = '') => {
  if (cond) console.log(`  ✔ ${label}`);
  else {
    failures += 1;
    console.log(`  ✖ ${label} ${extra}`);
  }
};

const api = async (method: string, path: string, { token, body }: { token?: string; body?: unknown } = {}) => {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json: any = null;
  try { json = await res.json(); } catch { /* 204 */ }
  return { status: res.status, body: json };
};

const login = async (email: string, password: string) => {
  const res = await api('POST', '/auth/login', { body: { email, password } });
  return res.body?.accessToken as string | undefined;
};

// ---------- Scenario ----------
console.log('\n[1] Health & seed data');
const health = await fetch(`http://127.0.0.1:${(server.address() as any).port}/health`).then((r) => r.json());
ok('health.status === ok', health.status === 'ok');

console.log('\n[2] Three roles log in');
const patient = await login('patient@yirfo.bf', 'Patient#2026');
const reception = await login('reception.centre@yirfo.bf', 'Reception#2026');
const doctor = await login('kabore@yirfo.bf', 'Doctor#2026');
const admin = await login('admin@yirfo.bf', 'Admin#2026');
ok('patient / receptionist / doctor / admin tokens', Boolean(patient && reception && doctor && admin));

console.log('\n[3] Patient browses clinics, doctors, slots (US02/US03)');
const clinics = await api('GET', '/clinics?q=yirfo', { token: patient });
ok('clinics list 200 with 2 clinics', clinics.status === 200 && clinics.body.data.length === 2);
const clinicId = clinics.body.data[0].id;
const doctors = await api('GET', `/clinics/${clinicId}/doctors`, { token: patient });
ok('doctors list 200', doctors.status === 200 && doctors.body.data.length >= 1);
const doctorId = doctors.body.data.find((d: any) => d.fullName.includes('Kaboré'))?.id;
const today = new Date().toISOString().slice(0, 10);
const slots = await api('GET', `/clinics/${clinicId}/doctors/${doctorId}/slots?date=${today}`, { token: patient });
ok('slots computed for today', slots.status === 200 && slots.body.data.slots.length === 36);

console.log('\n[4] Patient books the first free slot (US04)');
const free = slots.body.data.slots.find((s: any) => s.available);
const book = await api('POST', '/appointments', { token: patient, body: { doctorId, date: today, startTime: free.startTime } });
ok(`booking ${free.startTime} → 201`, book.status === 201, JSON.stringify(book.body));
const doubleBook = await api('POST', '/appointments', { token: patient, body: { doctorId, date: today, startTime: free.startTime } });
ok('double booking same slot → 409 (SLOT_TAKEN or APPOINTMENT_OVERLAP)', doubleBook.status === 409 && ['SLOT_TAKEN', 'APPOINTMENT_OVERLAP'].includes(doubleBook.body.error.code), JSON.stringify(doubleBook.body));

console.log('\n[5] Walk-in patient takes a day ticket (US06, R1/R2/R8)');
const reg = await api('POST', '/auth/register', { body: { name: 'Awa Walk-in', email: `awa-${Date.now()}@example.bf`, password: 'Passw0rd!23' } });
ok('public registration creates a PATIENT', reg.status === 201);
const ticket = await api('POST', `/clinics/${clinicId}/tickets`, { token: reg.body.accessToken });
ok('ticket issued 201 with number + position', ticket.status === 201 && ticket.body.data.number >= 1, JSON.stringify(ticket.body));
const me = await api('GET', '/tickets/me', { token: reg.body.accessToken });
ok('GET /tickets/me shows live position', me.status === 200 && me.body.data.position >= 1);

console.log('\n[6] Reception calls the next patient (US12, R3)');
const next = await api('POST', `/clinics/${clinicId}/queue/next`, { token: reception });
ok('call-next 200 — CALLED, "your turn"', next.status === 200 && next.body.data.position === 0);

console.log('\n[7] Reception closes the consultation (US13)');
const done = await api('POST', `/tickets/${next.body.data.id}/done`, { token: reception });
ok('ticket DONE 200', done.status === 200 && done.body.data.status === 'DONE');

console.log('\n[8] Check the appointment holder in at the desk (US14)');
const checkIn = await api('POST', `/clinics/${clinicId}/appointments/${book.body.data.id}/check-in`, { token: reception });
ok('check-in 201 (ticket with appointmentId)', checkIn.status === 201 && checkIn.body.data.appointmentId === book.body.data.id, JSON.stringify(checkIn.body));
const called2 = await api('POST', `/clinics/${clinicId}/queue/next`, { token: reception, body: { doctorId } });
ok('second call assigned to Dr Kaboré', called2.status === 200 && String(called2.body.data.doctorName).includes('Kaboré'));
const done2 = await api('POST', `/tickets/${called2.body.data.id}/done`, { token: doctor });
ok('assigned doctor closes it — 200', done2.status === 200);

console.log('\n[9] Doctor sees their day (US15, R9)');
const day = await api('GET', '/doctors/me/today', { token: doctor });
ok('doctor day list 200 with seen > 0', day.status === 200 && day.body.summary.seen >= 2, JSON.stringify(day.body.summary));

console.log('\n[10] Patient sees their visit history (US10)');
const visits = await api('GET', '/patients/me/visits', { token: patient });
ok('visits 200', visits.status === 200, JSON.stringify(visits.body));

console.log('\n[11] Admin creates staff (R16/R19)');
const created = await api('POST', '/admin/users', { token: admin, body: { name: 'New Rec', email: `new-rec-${Date.now()}@yirfo.bf`, role: 'RECEPTIONIST', clinicId } });
ok('staff created 201 + temporaryPassword shown once', created.status === 201 && Boolean(created.body.data.temporaryPassword));
const tempLogin = await login(created.body.data.user.email, created.body.data.temporaryPassword);
ok('temporary password works at login', Boolean(tempLogin));

console.log('\n[12] Waiting-room display (R15)');
const mint = await api('POST', `/clinics/${clinicId}/display/token`, { token: reception });
const display = await fetch(`${base}/clinics/${clinicId}/display`, { headers: { Authorization: `Bearer ${mint.body.data.token}` } }).then((r) => r.json());
ok('display shows numbers only — no names', Array.isArray(display.data.called) && !JSON.stringify(display).includes('patientName'));

console.log(`\n${failures === 0 ? 'ALL SMOKE CHECKS PASSED ✔' : `${failures} SMOKE CHECK(S) FAILED ✖`}`);
server.close();
server.closeAllConnections?.();
const { disconnectDb } = await import('../src/config/db.js');
await disconnectDb();
await mongod.stop();
process.exit(failures === 0 ? 0 : 1);
