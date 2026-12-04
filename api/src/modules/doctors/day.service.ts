import { randomUUID } from 'node:crypto';
import type { Types } from 'mongoose';

import { AppError, ErrorCode } from '../../shared/errors.js';
import { daysBetween, hhmmToMinutes, now, shiftDay, zonedDay } from '../../shared/clock.js';
import { pageMeta, type PageMeta } from '../../shared/pagination.js';
import { Clinic } from '../clinics/clinic.model.js';
import { Appointment } from '../appointments/appointment.model.js';
import { QueueTicket } from '../tickets/queue-ticket.model.js';
import { StatusBatch, type IBatchItem } from './status-batch.model.js';
import { Doctor } from './doctor.model.js';

/**
 * Doctor day + bulk status + history (cahier sections 24.1–24.3, rules R9,
 * R22 idempotent items, R24 undo window, R25 history scope).
 *
 * The connected DOCTOR account is always mapped through user.doctorId
 * (profile created by ADMIN/seed). Without a profile there is no patient
 * scope to apply, so the request is refused (403 DOCTOR_PROFILE_MISSING).
 */

export interface DoctorActor {
  id: string;
  doctorId: string | null;
  clinicId: string | null;
}

export interface DayItem {
  type: 'APPOINTMENT' | 'TICKET';
  id: string;
  /** 'HH:MM' for appointments, null for queue tickets. */
  time: string | null;
  /** Queue number for tickets, null for appointments. */
  number: number | null;
  patientName: string;
  source: 'APPOINTMENT' | 'QUEUE';
  status: 'BOOKED' | 'WAITING' | 'CALLED' | 'DONE' | 'NO_SHOW' | 'ABSENT' | 'CANCELLED';
}

/**
 * R9 scoping basis: the DOCTOR token carries doctorId (profile id); the DB
 * read confirms that profile really belongs to the account's clinic.
 */
async function requireDoctorContext(actor: { doctorId: string | null; clinicId: string | null }) {
  if (!actor.clinicId || !actor.doctorId) {
    throw new AppError(403, ErrorCode.DOCTOR_PROFILE_MISSING, 'No doctor profile is linked to this account');
  }
  const doctor = await Doctor.findOne({ _id: actor.doctorId, clinicId: actor.clinicId }).select({ _id: 1 }).lean();
  if (!doctor) throw new AppError(403, ErrorCode.DOCTOR_PROFILE_MISSING, 'No doctor profile is linked to this account');
  return doctor._id.toString();
}

function nameOf(map: Map<string, string>, id: string | null | undefined): string {
  return (id && map.get(id)) || 'Patient';
}

/** US15/R9 — today's list for the connected doctor, in order. */
export async function todayList(actor: DoctorActor): Promise<{
  day: string;
  summary: { toSee: number; seen: number; absent: number };
  data: DayItem[];
}> {
  const doctorId = await requireDoctorContext(actor);
  const doctor = (await Doctor.findById(doctorId).lean())!;
  const clinic = await Clinic.findById(doctor.clinicId).lean();
  const day = zonedDay(now(), clinic?.timezone ?? 'Africa/Ouagadougou');

  const appointments = await Appointment.find({ doctorId, date: day }).lean();
  const tickets = await QueueTicket.find({ doctorId, day }).lean();

  // Patient names only — never email/phone in staff lists (cahier section 6).
  const ids = [
    ...new Set([
      ...appointments.map((a) => a.patientId.toString()),
      ...tickets.filter((t) => t.patientId).map((t) => (t.patientId as Types.ObjectId).toString()),
    ]),
  ];
  const { User } = await import('../auth/user.model.js');
  const users = await User.find({ _id: { $in: ids } }).select({ name: 1, _id: 1 }).lean();
  const patientDocs = new Map(users.map((u) => [u._id.toString(), u.name]));

  const items: DayItem[] = [];

  for (const a of appointments) {
    items.push({
      type: 'APPOINTMENT',
      id: a._id.toString(),
      time: a.startTime,
      number: null,
      patientName: nameOf(patientDocs, a.patientId.toString()),
      source: 'APPOINTMENT',
      status: a.status === 'CANCELLED' ? 'CANCELLED' : a.status,
    });
  }
  for (const t of tickets) {
    if (t.status === 'CANCELLED' && t.cancelReason !== 'ABSENT') continue; // patient gave up — not the doctor's day list
    items.push({
      type: 'TICKET',
      id: t._id.toString(),
      time: null,
      number: t.number,
      patientName: t.patientId ? nameOf(patientDocs, t.patientId.toString()) : (t.walkInName ?? 'Patient'),
      source: t.source === 'DESK' ? 'QUEUE' : 'QUEUE',
      status: t.status === 'CANCELLED' ? 'ABSENT' : t.status,
    });
  }

  // "classée par heure puis par numéro de file" (section 24.1)
  items.sort((x, y) => {
    const tx = x.time ? hhmmToMinutes(x.time) : Number.POSITIVE_INFINITY;
    const ty = y.time ? hhmmToMinutes(y.time) : Number.POSITIVE_INFINITY;
    if (tx !== ty) return tx - ty;
    return (x.number ?? 0) - (y.number ?? 0);
  });

  const seen = items.filter((i) => i.status === 'DONE').length;
  const absent = items.filter((i) => i.status === 'NO_SHOW' || i.status === 'ABSENT').length;
  const toSee = items.filter((i) => i.status === 'BOOKED' || i.status === 'WAITING' || i.status === 'CALLED').length;

  return { day, summary: { toSee, seen, absent }, data: items };
}

// ---------------- R22/R23 — controlled bulk status ----------------

const MAX_BULK_ITEMS = 50;
const UNDO_WINDOW_MS = 60_000;

export interface BulkInputItem {
  type: 'APPOINTMENT' | 'TICKET';
  id: string;
  status: 'DONE' | 'NO_SHOW';
}

export interface BulkResultItem {
  id: string;
  type: string;
  ok: boolean;
  error?: string;
}

export async function bulkStatus(
  actor: DoctorActor,
  items: BulkInputItem[],
): Promise<{ batchId: string; updated: number; failed: number; results: BulkResultItem[] }> {
  if (items.length > MAX_BULK_ITEMS) {
    throw AppError.validation(`At most ${MAX_BULK_ITEMS} items per request`, [
      { field: 'items', message: `Maximum ${MAX_BULK_ITEMS} items` },
    ]);
  }
  const doctorId = await requireDoctorContext(actor);

  const results: BulkResultItem[] = [];
  const applied: IBatchItem[] = [];

  for (const item of items) {
    try {
      if (item.type === 'APPOINTMENT') {
        const appt = await Appointment.findOne({ _id: item.id, doctorId });
        if (!appt) throw new Error('NOT_FOUND');
        if (appt.status === item.status) {
          results.push({ id: item.id, type: item.type, ok: true }); // R23 idempotent no-op
          continue;
        }
        if (appt.status !== 'BOOKED') throw new Error('INVALID_TRANSITION');
        applied.push({ type: 'APPOINTMENT', id: appt._id.toString(), previous: 'BOOKED' });
        appt.status = item.status;
        await appt.save();
        results.push({ id: item.id, type: item.type, ok: true });
      } else {
        const ticket = await QueueTicket.findOne({ _id: item.id, doctorId });
        if (!ticket) throw new Error('NOT_FOUND');
        if (ticket.status === item.status) {
          results.push({ id: item.id, type: item.type, ok: true });
          continue;
        }
        if (ticket.status !== 'CALLED' || item.status !== 'DONE') throw new Error('INVALID_TRANSITION');
        applied.push({ type: 'TICKET', id: ticket._id.toString(), previous: 'CALLED' });
        ticket.status = 'DONE';
        ticket.doneAt = now();
        ticket.isActive = false;
        await ticket.save();
        results.push({ id: item.id, type: item.type, ok: true });
      }
    } catch (error) {
      results.push({ id: item.id, type: item.type, ok: false, error: (error as Error).message });
    }
  }

  const batchId = applied.length > 0 ? randomUUID() : '';
  if (applied.length > 0) {
    await StatusBatch.create({ doctorId: doctorId as unknown as never, batchId, items: applied, undoneAt: null, createdAt: now() });
  }

  const updated = results.filter((r) => r.ok).length;
  return { batchId, updated, failed: results.length - updated, results };
}

/** R24 — undo a bulk action within 60 s, by its author only. */
export async function undoBatch(actor: DoctorActor, batchId: string) {
  const doctorId = await requireDoctorContext(actor);
  const batch = await StatusBatch.findOne({ batchId, doctorId: doctorId as unknown as never });
  if (!batch) throw AppError.notFound('Status batch not found');
  if (batch.undoneAt) throw AppError.conflict('Batch already undone', ErrorCode.BATCH_WINDOW_EXPIRED);
  if (now().getTime() - batch.createdAt.getTime() > UNDO_WINDOW_MS) {
    throw AppError.conflict('Undo window (60 s) has expired', ErrorCode.BATCH_WINDOW_EXPIRED);
  }

  for (const item of batch.items) {
    if (item.type === 'APPOINTMENT') {
      await Appointment.updateOne({ _id: item.id, doctorId }, { $set: { status: item.previous } });
    } else {
      await QueueTicket.updateOne(
        { _id: item.id, doctorId },
        { $set: { status: item.previous, doneAt: null, isActive: true } },
      );
    }
  }
  batch.undoneAt = now();
  await batch.save();
  return { restored: batch.items.length };
}

// ---------------- R25 — doctor history ----------------

const MAX_HISTORY_DAYS = 90;

export interface HistoryQuery {
  from: string;
  to: string;
  page: number;
  limit: number;
}

export async function history(
  actor: DoctorActor,
  query: HistoryQuery,
): Promise<{ data: unknown[]; meta: PageMeta }> {
  const doctorId = await requireDoctorContext(actor);

  if (daysBetween(query.from, query.to) > MAX_HISTORY_DAYS) {
    throw new AppError(422, ErrorCode.PERIOD_TOO_LONG, 'History period is limited to 90 days');
  }

  const [appointments, tickets] = await Promise.all([
    Appointment.find({ doctorId, status: { $in: ['DONE', 'NO_SHOW'] }, date: { $gte: query.from, $lte: query.to } })
      .populate<{ patientId: { name: string } }>('patientId', 'name')
      .lean(),
    QueueTicket.find({ doctorId, status: 'DONE', day: { $gte: query.from, $lte: query.to } })
      .populate<{ patientId: { name: string } | null }>('patientId', 'name')
      .lean(),
  ]);

  type Row = { date: string; time: string | null; number: number | null; patientName: string; type: string; status: string; clinicId: string };
  const rows: Row[] = [
    ...appointments.map((a) => ({
      date: a.date,
      time: a.startTime,
      number: null as number | null,
      patientName: a.patientId ? (a.patientId as unknown as { name: string }).name : 'Patient',
      type: 'APPOINTMENT',
      status: a.status,
      clinicId: a.clinicId.toString(),
    })),
    ...tickets.map((t) => ({
      date: t.day,
      time: null,
      number: t.number,
      patientName: t.patientId ? (t.patientId as unknown as { name: string }).name : (t.walkInName ?? 'Patient'),
      type: 'TICKET',
      status: 'DONE',
      clinicId: t.clinicId.toString(),
    })),
  ];

  rows.sort((x, y) => (x.date === y.date ? (y.time ?? '').localeCompare(x.time ?? '') : y.date.localeCompare(x.date)));

  const total = rows.length;
  const start = (query.page - 1) * query.limit;
  return { data: rows.slice(start, start + query.limit), meta: pageMeta(total, query.page, query.limit) };
}

export type SummaryRange = '7' | '30' | 'month';

export async function historySummary(
  actor: DoctorActor,
  range: SummaryRange,
): Promise<{ from: string; to: string; seen: number; noShows: number; days: number; avgPerDay: number }> {
  const doctorId = await requireDoctorContext(actor);
  const doctor = (await Doctor.findById(doctorId).lean())!;
  const clinic = await Clinic.findById(doctor.clinicId).lean();
  const timezone = clinic?.timezone ?? 'Africa/Ouagadougou';
  const today = zonedDay(now(), timezone);

  let from: string;
  if (range === 'month') {
    from = `${today.slice(0, 7)}-01`;
  } else {
    from = shiftDay(today, -(Number(range) - 1));
  }

  const [seenAppointments, seenTickets, noShows] = await Promise.all([
    Appointment.countDocuments({ doctorId, status: 'DONE', date: { $gte: from, $lte: today } }),
    QueueTicket.countDocuments({ doctorId, status: 'DONE', day: { $gte: from, $lte: today } }),
    Appointment.countDocuments({ doctorId, status: 'NO_SHOW', date: { $gte: from, $lte: today } }),
  ]);
  const seen = seenAppointments + seenTickets;

  const days = daysBetween(from, today) + 1;
  return { from, to: today, seen, noShows, days, avgPerDay: Math.round((seen / days) * 10) / 10 };
}
