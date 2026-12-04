import { createHash } from 'node:crypto';
import type { Types } from 'mongoose';
import { SignJWT, jwtVerify } from 'jose';

import { env } from '../../config/env.js';
import { AppError, ErrorCode } from '../../shared/errors.js';
import { isClinicOpen, now, weekdayOfDate, zonedDay, zonedMinutes } from '../../shared/clock.js';
import { writeAudit } from '../audit/audit-log.model.js';
import { Appointment } from '../appointments/appointment.model.js';
import { Clinic, type IClinic } from '../clinics/clinic.model.js';
import { Doctor } from '../doctors/doctor.model.js';
import { verifyCheckInQr } from '../appointments/appointments.service.js';
import { positionFor, type PositionPayload } from './queue-view.js';
import { broadcast } from './realtime.js';
import { Counter, QueueTicket, type IQueueTicket, type TicketSource } from './queue-ticket.model.js';
import type { IAppointment } from '../appointments/appointment.model.js';

/**
 * Queue tickets (cahier sections 4.2, 5, 21):
 *   R1  — one ACTIVE ticket per patient per clinic  → partial unique index
 *   R2  — strict FIFO numbers                       → atomic $inc/upsert counter
 *   R3  — atomic call-next                          → one findOneAndUpdate, sorted
 *   R4  — patient sees ONLY their own ticket
 *   R5  — staff scoped to their own clinic
 *   R8  — self-service tickets only on the server clock, during opening hours
 *   R10 — walk-in desk tickets
 *   R11 — revert a call within 60 s by its author
 *   R12 — pause the queue
 *   R14 — single-use signed QR check-in
 */

const REVERT_WINDOW_MS = 60_000;

interface TicketDoc extends IQueueTicket {
  _id: Types.ObjectId;
}

async function loadClinic(clinicId: string): Promise<IClinic & { _id: Types.ObjectId }> {
  const clinic = (await Clinic.findById(clinicId).lean()) as (IClinic & { _id: Types.ObjectId }) | null;
  if (!clinic) throw AppError.notFound('Clinic not found');
  return clinic;
}

/** R2 — atomic sequence: findOneAndUpdate $inc + upsert on counters. */
async function nextNumber(clinicId: string, day: string): Promise<number> {
  const counter = await Counter.findOneAndUpdate(
    { _id: `${clinicId}:${day}` },
    { $inc: { seq: 1 } },
    { upsert: true, returnDocument: 'after' },
  );
  return counter.seq;
}

function mapDuplicateKey(error: unknown): AppError | null {
  const err = error as { code?: number; keyPattern?: Record<string, number>; message?: string };
  if (err?.code !== 11000) return null;
  const keys = err.keyPattern ?? {};
  const msg = err.message ?? '';
  if (keys.appointmentId || msg.includes('uniq_active_appointment')) {
    return AppError.conflict('This appointment is already checked in', ErrorCode.ALREADY_CHECKED_IN);
  }
  if (keys.walkInPhone || msg.includes('uniq_active_walkin_phone')) {
    return AppError.conflict('A ticket with this phone number is already active', ErrorCode.WALK_IN_PHONE_TAKEN);
  }
  if (keys.patientId || msg.includes('uniq_active_patient_clinic')) {
    return AppError.conflict('You already have an active ticket at this clinic', ErrorCode.TICKET_ALREADY_ACTIVE);
  }
  return AppError.conflict('Resource already exists');
}

export interface StaffActor {
  id: string;
  role: string;
  clinicId: string | null;
  doctorId: string | null;
}

export interface IssueOptions {
  source: TicketSource;
  appointmentId?: string | null;
  doctorId?: string | null;
  walkInName?: string | null;
  walkInPhone?: string | null;
  /** R8 applies to patient self-service only; desk operations are exempt. */
  enforceOpenHours?: boolean;
}

async function ticketWithPosition(ticket: TicketDoc): Promise<PositionPayload> {
  const clinic = (await Clinic.findById(ticket.clinicId).lean()) || null;
  return positionFor(ticket, clinic);
}

/** Creates the ticket and pushes the new positions to SSE subscribers. */
async function issueTicket(clinicId: string, patientId: string | null, options: IssueOptions): Promise<TicketDoc> {
  const clinic = await loadClinic(clinicId);
  const day = zonedDay(now(), clinic.timezone);

  if (options.enforceOpenHours) {
    const current = now();
    const open = isClinicOpen(
      clinic.openingHours,
      weekdayOfDate(day),
      zonedMinutes(current, clinic.timezone),
    );
    if (!open) {
      throw new AppError(422, ErrorCode.CLINIC_CLOSED, 'The clinic is closed right now — come back during opening hours');
    }
  }

  const number = await nextNumber(clinicId, day);
  try {
    const ticket = (await QueueTicket.create({
      clinicId,
      patientId,
      day,
      number,
      status: 'WAITING',
      isActive: true,
      source: options.source,
      appointmentId: options.appointmentId ?? null,
      doctorId: options.doctorId ?? null,
      walkInName: options.walkInName ?? null,
      walkInPhone: options.walkInPhone ?? null,
    })) as unknown as TicketDoc;

    void broadcast(clinicId, day).catch(() => undefined);
    return ticket;
  } catch (error) {
    const mapped = mapDuplicateKey(error);
    if (mapped) throw mapped;
    throw error;
  }
}

// ---------------- Patient endpoints (R4/R8) ----------------

export async function takeTicket(patientId: string, clinicId: string): Promise<{ ticket: TicketDoc; position: PositionPayload }> {
  const ticket = await issueTicket(clinicId, patientId, { source: 'APP', enforceOpenHours: true });
  writeAudit({ clinicId, userId: patientId, action: 'CHECK_IN', ticketId: ticket._id.toString(), meta: { source: 'APP' } });
  return { ticket, position: await ticketWithPosition(ticket) };
}

/** Latest active ticket of the patient (optionally scoped to one clinic). */
async function findActiveTicket(patientId: string, clinicId?: string): Promise<TicketDoc | null> {
  const filter: Record<string, unknown> = { patientId, isActive: true };
  if (clinicId) filter.clinicId = clinicId;
  return (await QueueTicket.findOne(filter).sort({ createdAt: -1 }).lean()) as TicketDoc | null;
}

export async function myTicket(patientId: string, clinicId?: string) {
  const ticket = await findActiveTicket(patientId, clinicId);
  if (!ticket) throw new AppError(404, ErrorCode.NO_ACTIVE_TICKET, 'You have no active ticket');
  return { ticket, position: await ticketWithPosition(ticket) };
}

export async function cancelMyTicket(patientId: string, clinicId?: string): Promise<void> {
  const ticket = await findActiveTicket(patientId, clinicId);
  if (!ticket) throw new AppError(404, ErrorCode.NO_ACTIVE_TICKET, 'You have no active ticket');
  ticket.status = 'CANCELLED';
  ticket.isActive = false;
  ticket.cancelReason = 'PATIENT_CANCELLED';
  await QueueTicket.updateOne({ _id: ticket._id }, { $set: { status: 'CANCELLED', isActive: false, cancelReason: 'PATIENT_CANCELLED' } });
  void broadcast(ticket.clinicId.toString(), ticket.day).catch(() => undefined);
}

// ---------------- Staff endpoints (R5) ----------------

function requireOwnClinic(user: { clinicId: string | null }, clinicId: string): void {
  if (!user.clinicId || user.clinicId !== clinicId) {
    throw AppError.forbidden('You can only act within your own clinic');
  }
}

async function staffTicketDTO(ticket: TicketDoc) {
  const [patientName, doctorName] = await Promise.all([
    ticket.patientId
      ? (await import('../auth/user.model.js')).User.findById(ticket.patientId).select({ name: 1 }).lean().then((u) => u?.name ?? null)
      : Promise.resolve(ticket.walkInName ?? null),
    ticket.doctorId
      ? Doctor.findById(ticket.doctorId).select({ fullName: 1 }).lean().then((d) => d?.fullName ?? null)
      : Promise.resolve(null),
  ]);
  return {
    id: ticket._id.toString(),
    clinicId: ticket.clinicId.toString(),
    day: ticket.day,
    number: ticket.number,
    status: ticket.status,
    source: ticket.source,
    patientName,
    doctorName,
    appointmentId: ticket.appointmentId ? ticket.appointmentId.toString() : null,
    calledAt: ticket.calledAt,
    recallCount: ticket.recallCount,
    createdAt: ticket.createdAt,
  };
}

/** US12/R3 — atomic call-next: one sorted findOneAndUpdate. */
export async function callNext(
  user: StaffActor,
  clinicId: string,
  doctorId: string | null,
) {
  requireOwnClinic(user, clinicId);
  const clinic = await loadClinic(clinicId);

  // R12 — paused queue refuses to advance.
  if (clinic.queuePaused) {
    throw AppError.conflict(`Queue is paused${clinic.pausedReason ? `: ${clinic.pausedReason}` : ''}`, ErrorCode.QUEUE_PAUSED);
  }

  if (doctorId) {
    const doctor = await Doctor.findOne({ _id: doctorId, clinicId });
    if (!doctor) throw AppError.validation('Unknown doctor for this clinic');
  }

  const day = zonedDay(now(), clinic.timezone);
  const ticket = (await QueueTicket.findOneAndUpdate(
    { clinicId, day, status: 'WAITING' },
    {
      $set: {
        status: 'CALLED',
        calledAt: now(),
        calledBy: user.id,
        ...(doctorId ? { doctorId } : {}),
        isActive: true,
      },
    },
    { sort: { number: 1 }, returnDocument: 'after' },
  ).exec()) as TicketDoc | null;

  if (!ticket) throw new AppError(404, ErrorCode.QUEUE_EMPTY, 'The queue is empty');

  writeAudit({ clinicId, userId: user.id, action: 'CALL_NEXT', ticketId: ticket._id.toString(), meta: { number: ticket.number } });
  void broadcast(clinicId, day).catch(() => undefined);
  return { ticket, dto: await staffTicketDTO(ticket), position: await ticketWithPosition(ticket) };
}

async function loadStaffTicket(user: StaffActor, ticketId: string): Promise<TicketDoc> {
  const ticket = (await QueueTicket.findById(ticketId).lean()) as TicketDoc | null;
  if (!ticket) throw AppError.notFound('Ticket not found');
  if (user.role === 'DOCTOR') {
    if (!user.doctorId || ticket.doctorId?.toString() !== user.doctorId) {
      throw AppError.forbidden('You can only act on tickets assigned to you'); // R9
    }
  } else {
    requireOwnClinic(user, ticket.clinicId.toString()); // R5
  }
  return ticket;
}

/** US13 — close a consultation (DONE). Receptionist or assigned doctor. */
export async function markDone(user: StaffActor, ticketId: string) {
  const ticket = await loadStaffTicket(user, ticketId);
  if (ticket.status !== 'CALLED') {
    throw AppError.conflict(`Only a CALLED ticket can be completed (current: ${ticket.status})`, ErrorCode.INVALID_TICKET_STATUS);
  }
  ticket.status = 'DONE';
  ticket.doneAt = now();
  ticket.isActive = false;
  await QueueTicket.updateOne(
    { _id: ticket._id },
    { $set: { status: 'DONE', doneAt: ticket.doneAt, isActive: false } },
  );
  await cascadeAppointment(ticket, 'DONE');
  writeAudit({ clinicId: ticket.clinicId.toString(), userId: user.id, action: 'TICKET_DONE', ticketId: ticket._id.toString() });
  void broadcast(ticket.clinicId.toString(), ticket.day).catch(() => undefined);
  return { ticket, dto: await staffTicketDTO(ticket) };
}

/** US13 — mark the called patient absent (CANCELLED + motif ABSENT). */
export async function markAbsent(user: StaffActor, ticketId: string) {
  if (user.role !== 'RECEPTIONIST') throw AppError.forbidden('Only receptionists can mark a patient absent');
  const ticket = await loadStaffTicket(user, ticketId);
  if (ticket.status !== 'CALLED') {
    throw AppError.conflict(`Only a CALLED ticket can be marked absent (current: ${ticket.status})`, ErrorCode.INVALID_TICKET_STATUS);
  }
  ticket.status = 'CANCELLED';
  ticket.cancelReason = 'ABSENT';
  ticket.isActive = false;
  await QueueTicket.updateOne(
    { _id: ticket._id },
    { $set: { status: 'CANCELLED', cancelReason: 'ABSENT', isActive: false } },
  );
  await cascadeAppointment(ticket, 'NO_SHOW');
  writeAudit({ clinicId: ticket.clinicId.toString(), userId: user.id, action: 'TICKET_ABSENT', ticketId: ticket._id.toString() });
  void broadcast(ticket.clinicId.toString(), ticket.day).catch(() => undefined);
  return { ticket, dto: await staffTicketDTO(ticket) };
}

/** US23/R11 — re-announce the call for a CALLED ticket. */
export async function recall(user: StaffActor, ticketId: string) {
  const ticket = await loadStaffTicket(user, ticketId);
  if (ticket.status !== 'CALLED') {
    throw AppError.conflict('Only a CALLED ticket can be recalled', ErrorCode.INVALID_TICKET_STATUS);
  }
  const updated = (await QueueTicket.findOneAndUpdate(
    { _id: ticket._id },
    { $inc: { recallCount: 1 } },
    { returnDocument: 'after' },
  ).exec()) as unknown as TicketDoc;
  writeAudit({ clinicId: updated.clinicId.toString(), userId: user.id, action: 'RECALL', ticketId: updated._id.toString() });
  void broadcast(updated.clinicId.toString(), updated.day).catch(() => undefined);
  return staffTicketDTO(updated);
}

/** R11 — undo my own call within 60 s; the ticket keeps its number. */
export async function revertCall(user: StaffActor, ticketId: string) {
  const ticket = await loadStaffTicket(user, ticketId);
  if (ticket.calledBy?.toString() !== user.id) {
    throw AppError.forbidden('Only the receptionist who made the call can revert it');
  }
  if (ticket.status !== 'CALLED') {
    throw AppError.conflict('Only a CALLED ticket can be reverted', ErrorCode.INVALID_TICKET_STATUS);
  }
  if (!ticket.calledAt || now().getTime() - ticket.calledAt.getTime() > REVERT_WINDOW_MS) {
    throw AppError.conflict('The 60-second revert window has expired', ErrorCode.REVERT_WINDOW_EXPIRED);
  }
  await QueueTicket.updateOne(
    { _id: ticket._id },
    { $set: { status: 'WAITING', calledAt: null, calledBy: null, revertedAt: now(), isActive: true } },
  );
  writeAudit({ clinicId: ticket.clinicId.toString(), userId: user.id, action: 'REVERT_CALL', ticketId: ticket._id.toString() });
  void broadcast(ticket.clinicId.toString(), ticket.day).catch(() => undefined);
  return staffTicketDTO((await QueueTicket.findById(ticket._id).lean()) as TicketDoc);
}

/** R10 — desk ticket for a patient without the app. */
export async function walkInTicket(
  user: StaffActor,
  clinicId: string,
  input: { fullName: string; phone?: string | null },
) {
  requireOwnClinic(user, clinicId);
  const ticket = await issueTicket(clinicId, null, {
    source: 'DESK',
    walkInName: input.fullName,
    walkInPhone: input.phone ?? null,
  });
  writeAudit({ clinicId, userId: user.id, action: 'CHECK_IN', ticketId: ticket._id.toString(), meta: { source: 'DESK' } });
  return staffTicketDTO(ticket);
}

/** R12 — pause/resume the queue with a reason patients can see. */
export async function setQueuePause(
  user: StaffActor,
  clinicId: string,
  paused: boolean,
  reason: string | null,
) {
  requireOwnClinic(user, clinicId);
  const clinic = await loadClinic(clinicId);
  await Clinic.updateOne(
    { _id: clinic._id },
    { $set: { queuePaused: paused, pausedReason: paused ? reason : null } },
  );
  writeAudit({ clinicId, userId: user.id, action: paused ? 'QUEUE_PAUSE' : 'QUEUE_RESUME', meta: { reason } });
  void broadcast(clinicId, zonedDay(now(), clinic.timezone)).catch(() => undefined);
  return { queuePaused: paused, pausedReason: paused ? reason : null };
}

async function cascadeAppointment(ticket: TicketDoc, status: 'DONE' | 'NO_SHOW'): Promise<void> {
  if (!ticket.appointmentId) return;
  await Appointment.updateOne(
    { _id: ticket.appointmentId, status: 'BOOKED' },
    { $set: { status } },
  );
}

/** US14 — receptionist checks an appointment holder into the queue. */
export async function checkInAppointment(
  user: StaffActor,
  clinicId: string,
  appointmentId: string,
) {
  requireOwnClinic(user, clinicId);
  const clinic = await loadClinic(clinicId);
  const appt = (await Appointment.findOne({ _id: appointmentId, clinicId }).lean()) as
    | (IAppointment & { _id: Types.ObjectId })
    | null;
  if (!appt) throw AppError.notFound('Appointment not found'); // R5 — never leak other clinics
  if (appt.status !== 'BOOKED') {
    throw AppError.conflict(`Only a BOOKED appointment can be checked in (current: ${appt.status})`, ErrorCode.INVALID_STATUS_TRANSITION);
  }
  if (appt.date !== zonedDay(now(), clinic.timezone)) {
    throw AppError.conflict('Only today’s appointments can be checked in', ErrorCode.NOT_TODAY);
  }

  const ticket = await issueTicket(clinicId, appt.patientId.toString(), {
    source: 'APP',
    appointmentId: appt._id.toString(),
    doctorId: appt.doctorId.toString(),
  });
  writeAudit({ clinicId, userId: user.id, action: 'CHECK_IN', ticketId: ticket._id.toString(), appointmentId: appt._id.toString() });
  return { ticket, dto: await staffTicketDTO(ticket), position: await ticketWithPosition(ticket) };
}

/** R14 — single-use signed QR check-in. */
export async function checkInByQr(
  user: StaffActor,
  clinicId: string,
  token: string,
) {
  requireOwnClinic(user, clinicId);
  const payload = await verifyCheckInQr(token);
  if (payload.cid !== clinicId) {
    throw new AppError(401, ErrorCode.INVALID_QR, 'This QR code belongs to another clinic');
  }

  const clinic = await loadClinic(clinicId);
  const appt = (await Appointment.findById(payload.aid).lean()) as (IAppointment & { _id: Types.ObjectId }) | null;
  if (!appt || appt.clinicId.toString() !== clinicId) {
    throw new AppError(401, ErrorCode.INVALID_QR, 'Invalid or expired QR token');
  }
  if (appt.status !== 'BOOKED') {
    throw AppError.conflict('This appointment can no longer be checked in', ErrorCode.INVALID_STATUS_TRANSITION);
  }
  if (appt.date !== zonedDay(now(), clinic.timezone)) {
    throw AppError.conflict('Only today’s appointments can be checked in', ErrorCode.NOT_TODAY);
  }

  // R14 — consume the token atomically: single use.
  const consumed = await Appointment.findOneAndUpdate(
    { _id: appt._id, qrUsedAt: null },
    { $set: { qrUsedAt: now() } },
    { returnDocument: 'after' },
  );
  if (!consumed) throw AppError.conflict('This QR code has already been used', ErrorCode.ALREADY_CHECKED_IN);

  // The token stays consumed even if ticket creation conflicts (single use by design).
  const ticket = await issueTicket(clinicId, appt.patientId.toString(), {
    source: 'APP',
    appointmentId: appt._id.toString(),
    doctorId: appt.doctorId.toString(),
  });
  writeAudit({ clinicId, userId: user.id, action: 'CHECK_IN_QR', ticketId: ticket._id.toString(), appointmentId: appt._id.toString() });
  return { ticket, dto: await staffTicketDTO(ticket), position: await ticketWithPosition(ticket) };
}

/** US11 — the clinic queue of the day (staff view, names included). */
export async function clinicQueue(
  clinicId: string,
  page: number,
  limit: number,
): Promise<{ data: unknown[]; meta: import('../../shared/pagination.js').PageMeta }> {
  const clinic = await loadClinic(clinicId);
  const day = zonedDay(now(), clinic.timezone);
  const { pageMeta } = await import('../../shared/pagination.js');

  const filter = { clinicId, day };
  const [tickets, total] = await Promise.all([
    QueueTicket.find(filter)
      .sort({ number: 1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean()
      .then((rows) => rows as unknown as TicketDoc[]),
    QueueTicket.countDocuments(filter),
  ]);

  const data = await Promise.all(tickets.map((t) => staffTicketDTO(t)));
  return { data, meta: pageMeta(total, page, limit) };
}

/** US21 — reception dashboard numbers. */
export async function queueStats(clinicId: string) {
  const clinic = await loadClinic(clinicId);
  const day = zonedDay(now(), clinic.timezone);
  const base = { clinicId, day };

  const [waiting, inProgress, doneToday, earliestWaiting] = await Promise.all([
    QueueTicket.countDocuments({ ...base, status: 'WAITING' }),
    QueueTicket.countDocuments({ ...base, status: 'CALLED' }),
    QueueTicket.countDocuments({ ...base, status: 'DONE' }),
    QueueTicket.findOne({ ...base, status: 'WAITING' }).sort({ number: 1 }).select({ createdAt: 1 }).lean(),
  ]);

  const { avgConsultationMinutes } = await import('./queue-view.js');
  const avg = await avgConsultationMinutes(clinicId, day, clinic);

  const longestWaitingMinutes = earliestWaiting?.createdAt
    ? Math.max(0, Math.round((now().getTime() - earliestWaiting.createdAt.getTime()) / 60_000))
    : 0;

  return {
    day,
    waiting,
    inProgress,
    doneToday,
    longestWaitingMinutes,
    avgConsultationMinutes: avg,
    queuePaused: clinic.queuePaused,
    pausedReason: clinic.queuePaused ? clinic.pausedReason ?? null : null,
  };
}

// ---------------- Waiting-room display (R15) ----------------

function displaySecret(): Uint8Array {
  // Dedicated derived secret — display tokens never authenticate as users.
  return createHash('sha256').update(`${env.JWT_ACCESS_SECRET}:display`).digest();
}

/** Mints a long-lived screen token for the waiting-room display (section 21). */
export async function signDisplayToken(clinicId: string): Promise<{ token: string }> {
  const token = await new SignJWT({ scope: 'display', cid: clinicId })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('30d')
    .sign(displaySecret());
  return { token };
}

export async function verifyDisplayToken(clinicId: string, token: string): Promise<void> {
  try {
    const { payload } = await jwtVerify(token, displaySecret());
    if (payload.scope !== 'display' || payload.cid !== clinicId) throw new Error('scope/clinic mismatch');
  } catch {
    throw new AppError(401, ErrorCode.INVALID_QR, 'Invalid display token');
  }
}

/**
 * R15 — the waiting-room screen sees ONLY called numbers and the room
 * (doctor), never a patient name.
 */
export async function displayView(clinicId: string): Promise<{
  day: string;
  queuePaused: boolean;
  pausedReason: string | null;
  called: { number: number; doctorName: string | null; calledAt: Date }[];
}> {
  const clinic = await loadClinic(clinicId);
  const day = zonedDay(now(), clinic.timezone);
  const called = await QueueTicket.find({ clinicId, day, status: 'CALLED' })
    .sort({ calledAt: -1 })
    .limit(10)
    .populate<{ doctorId: { fullName: string } | null }>('doctorId', 'fullName')
    .lean();

  return {
    day,
    queuePaused: clinic.queuePaused,
    pausedReason: clinic.queuePaused ? clinic.pausedReason ?? null : null,
    called: called.map((t) => ({
      number: t.number,
      doctorName: (t.doctorId as unknown as { fullName: string } | null)?.fullName ?? null,
      calledAt: t.calledAt ?? t.createdAt ?? now(),
    })),
  };
}
