import type { Types } from 'mongoose';

import { now } from '../../shared/clock.js';
import { Clinic, type IClinic } from '../clinics/clinic.model.js';
import { QueueTicket, type IQueueTicket } from './queue-ticket.model.js';

/**
 * Patient queue view (cahier section 4.2 "Position et attente"):
 *   position = WAITING tickets of the same clinic/day with a smaller number + 1
 *   estimated wait = position × average DONE consultation duration of the day,
 *   default clinic value until enough samples; rounded to 5 minutes.
 *   A CALLED ticket means "it's your turn".
 *
 * The patient NEVER receives anyone else's data — just numbers (R4).
 */

const MIN_SAMPLES = 3;
const WAIT_ROUND_TO = 5;

export interface PositionPayload {
  ticketId: string;
  number: number;
  status: 'WAITING' | 'CALLED';
  /** 0 means "it's your turn". */
  position: number;
  ahead: number;
  estimatedWaitMinutes: number;
  updatedAt: string;
}

export async function avgConsultationMinutes(clinicId: string, day: string, clinic: IClinic | null): Promise<number> {
  const rows = await QueueTicket.find({
    clinicId,
    day,
    status: 'DONE',
    doneAt: { $exists: true, $ne: null },
    calledAt: { $exists: true, $ne: null },
  })
    .select({ calledAt: 1, doneAt: 1, _id: 0 })
    .lean();

  if (rows.length < MIN_SAMPLES) {
    return clinic?.avgConsultationMinutesDefault ?? 10;
  }
  const total = rows.reduce((sum, r) => sum + (r.doneAt!.getTime() - r.calledAt!.getTime()), 0);
  return Math.max(1, Math.round(total / rows.length / 60_000));
}

export async function positionFor(
  ticket: IQueueTicket & { _id: Types.ObjectId },
  clinic: IClinic | null,
): Promise<PositionPayload> {
  const ahead =
    ticket.status === 'WAITING'
      ? await QueueTicket.countDocuments({
          clinicId: ticket.clinicId,
          day: ticket.day,
          status: 'WAITING',
          number: { $lt: ticket.number },
        })
      : 0;
  const position = ticket.status === 'WAITING' ? ahead + 1 : 0;

  let wait = 0;
  if (ticket.status === 'WAITING') {
    const avg = await avgConsultationMinutes(ticket.clinicId.toString(), ticket.day, clinic);
    wait = Math.round((position * avg) / WAIT_ROUND_TO) * WAIT_ROUND_TO;
  }

  return {
    ticketId: ticket._id.toString(),
    number: ticket.number,
    status: ticket.status as 'WAITING' | 'CALLED',
    position,
    ahead,
    estimatedWaitMinutes: wait,
    updatedAt: now().toISOString(),
  };
}

export interface QueueRow {
  id: string;
  number: number;
  status: string;
  source: 'APP' | 'DESK';
  patientName: string;
  appointmentId: string | null;
  doctorId: string | null;
  createdAt: Date;
  calledAt: Date | null;
  waitingMinutes: number;
  recallCount: number;
}

/**
 * Staff view — names are allowed here (receptionists need them, cahier 21.2)
 * but ONLY for the staff endpoint, never in patient payloads.
 */
export async function queueSnapshot(clinicId: string, day: string): Promise<{
  day: string;
  queuePaused: boolean;
  pausedReason: string | null;
  called: QueueRow[];
  waiting: QueueRow[];
}> {
  const clinic = await Clinic.findById(clinicId).lean();
  const tickets = await QueueTicket.find({ clinicId, day, status: { $in: ['WAITING', 'CALLED'] } })
    .sort({ number: 1 })
    .populate<{ patientId: { name: string } | null }>('patientId', 'name')
    .lean();

  type RowDoc = IQueueTicket & { _id: Types.ObjectId; patientId: { name: string } | null };
  const toRow = (raw: unknown): QueueRow => {
    const t = raw as RowDoc;
    const patientName = t.patientId ? t.patientId.name : (t.walkInName ?? 'Patient');
    return {
      id: t._id.toString(),
      number: t.number,
      status: t.status,
      source: t.source,
      patientName,
      appointmentId: t.appointmentId ? t.appointmentId.toString() : null,
      doctorId: t.doctorId ? t.doctorId.toString() : null,
      createdAt: t.createdAt ?? now(),
      calledAt: t.calledAt ?? null,
      waitingMinutes: Math.max(
        0,
        Math.round(((t.calledAt ?? now()).getTime() - (t.createdAt ?? now()).getTime()) / 60_000),
      ),
      recallCount: t.recallCount,
    };
  };

  return {
    day,
    queuePaused: clinic?.queuePaused ?? false,
    pausedReason: clinic?.queuePaused ? clinic.pausedReason ?? null : null,
    called: tickets.filter((t) => t.status === 'CALLED').map(toRow),
    waiting: tickets.filter((t) => t.status === 'WAITING').map(toRow),
  };
}
