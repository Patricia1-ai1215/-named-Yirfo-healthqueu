import type { Types } from 'mongoose';

import { pageMeta, type PageMeta } from '../../shared/pagination.js';
import { Clinic } from '../clinics/clinic.model.js';
import { Doctor } from '../doctors/doctor.model.js';
import { Appointment } from '../appointments/appointment.model.js';
import { QueueTicket } from '../tickets/queue-ticket.model.js';

/**
 * US10 — patient visit history (cahier section 4.2 "Historique"):
 * DONE / NO_SHOW appointments + DONE tickets. Strictly no medical field —
 * date, clinic, doctor, status, type only. Scoped to the caller (R4).
 */
export async function myVisits(
  patientId: string,
  page: number,
  limit: number,
): Promise<{ data: unknown[]; meta: PageMeta }> {
  const [appointments, tickets] = await Promise.all([
    Appointment.find({ patientId, status: { $in: ['DONE', 'NO_SHOW'] } }).lean(),
    QueueTicket.find({ patientId, status: 'DONE' }).lean(),
  ]);

  const clinicIds = [...new Set([...appointments, ...tickets].map((a) => a.clinicId.toString()))];
  const doctorIds = [...new Set([...appointments, ...tickets].map((a) => a.doctorId?.toString() ?? '').filter(Boolean))];

  const [clinics, doctors] = await Promise.all([
    Clinic.find({ _id: { $in: clinicIds } }).select({ name: 1 }).lean(),
    Doctor.find({ _id: { $in: doctorIds } }).select({ fullName: 1 }).lean(),
  ]);
  const clinicNames = new Map(clinics.map((c) => [c._id.toString(), c.name]));
  const doctorNames = new Map(doctors.map((d) => [d._id.toString(), d.fullName]));

  type Visit = {
    type: 'APPOINTMENT' | 'QUEUE';
    id: string;
    date: string;
    time: string | null;
    clinicName: string;
    doctorName: string | null;
    status: string;
  };

  const visits: Visit[] = [
    ...appointments.map((a) => ({
      type: 'APPOINTMENT' as const,
      id: a._id.toString(),
      date: a.date,
      time: a.startTime,
      clinicName: clinicNames.get(a.clinicId.toString()) ?? 'Clinic',
      doctorName: doctorNames.get(a.doctorId?.toString() ?? '') ?? null,
      status: a.status,
    })),
    ...tickets.map((t) => ({
      type: 'QUEUE' as const,
      id: t._id.toString(),
      date: t.day,
      time: null,
      clinicName: clinicNames.get(t.clinicId.toString()) ?? 'Clinic',
      doctorName: t.doctorId ? doctorNames.get(t.doctorId.toString()) ?? null : null,
      status: 'DONE',
    })),
  ];

  visits.sort((x, y) => (x.date === y.date ? (y.time ?? '').localeCompare(x.time ?? '') : y.date.localeCompare(x.date)));

  const total = visits.length;
  const start = (page - 1) * limit;
  return { data: visits.slice(start, start + limit), meta: pageMeta(total, page, limit) };
}

export type VisitDoc = Types.ObjectId;
