import { createHash } from 'node:crypto';
import type { Types } from 'mongoose';
import { SignJWT, jwtVerify } from 'jose';

import { env } from '../../config/env.js';
import { AppError, ErrorCode } from '../../shared/errors.js';
import { hhmmToMinutes, now, weekdayOfDate, zonedDay, zonedMinutes } from '../../shared/clock.js';
import { pageMeta, type PageMeta } from '../../shared/pagination.js';
import { Clinic } from '../clinics/clinic.model.js';
import { Doctor, type IDoctor } from '../doctors/doctor.model.js';
import { resolveBookableWindow } from '../doctors/slots.service.js';
import { Appointment, type IAppointment } from './appointment.model.js';

/**
 * Appointments (cahier section 4.2 "Rendez-vous", rules R6, R7 and API6).
 *clinicId is ALWAYS derived from the doctor — never read from the client.
 */

const MAX_ACTIVE_APPOINTMENTS = 20; // API6: plafond de rendez-vous actifs par patient

function qrSecret(): Uint8Array {
  // Dedicated derived secret: a leaked access-token secret must not also forge QR tokens.
  return createHash('sha256').update(`${env.JWT_ACCESS_SECRET}:qr-checkin`).digest();
}

export interface AppointmentDTO {
  id: string;
  patientId: string;
  doctorId: string;
  clinicId: string;
  date: string;
  startTime: string;
  endTime: string;
  status: string;
  qrUsedAt: string | null;
  createdAt?: Date;
}

export function toAppointmentDTO(appt: IAppointment & { _id: Types.ObjectId }): AppointmentDTO {
  return {
    id: appt._id.toString(),
    patientId: appt.patientId.toString(),
    doctorId: appt.doctorId.toString(),
    clinicId: appt.clinicId.toString(),
    date: appt.date,
    startTime: appt.startTime,
    endTime: appt.endTime,
    status: appt.status,
    qrUsedAt: appt.qrUsedAt ? appt.qrUsedAt.toISOString() : null,
    createdAt: appt.createdAt,
  };
}

export interface BookInput {
  doctorId: string;
  date: string;
  startTime: string;
}

export async function bookAppointment(patientId: string, input: BookInput): Promise<AppointmentDTO> {
  const doctor = (await Doctor.findById(input.doctorId).lean()) as (IDoctor & { _id: Types.ObjectId }) | null;
  if (!doctor) throw AppError.notFound('Doctor not found');

  const clinic = await Clinic.findById(doctor.clinicId).lean();
  const timezone = clinic?.timezone ?? 'Africa/Ouagadougou';
  const today = zonedDay(now(), timezone);

  // R7 — no booking in the past (server clock, clinic timezone).
  if (input.date < today) {
    throw new AppError(422, ErrorCode.PAST_DATE, 'Cannot book an appointment in the past');
  }

  // R7 — must fall on the doctor's slot grid for that weekday.
  const endTime = resolveBookableWindow(doctor, input.date, input.startTime);

  if (input.date === today && hhmmToMinutes(input.startTime) <= zonedMinutes(now(), timezone)) {
    throw new AppError(422, ErrorCode.SLOT_IN_PAST, 'The requested slot has already started');
  }

  // API6 — a patient cannot hold two overlapping bookings on the same day.
  const overlap = await Appointment.countDocuments({
    patientId,
    date: input.date,
    status: 'BOOKED',
    startTime: { $lt: endTime },
    endTime: { $gt: input.startTime },
  });
  if (overlap > 0) {
    throw AppError.conflict('You already have an appointment at this time', ErrorCode.APPOINTMENT_OVERLAP);
  }

  // API6 — cap on active appointments.
  const active = await Appointment.countDocuments({ patientId, status: 'BOOKED' });
  if (active >= MAX_ACTIVE_APPOINTMENTS) {
    throw AppError.conflict(
      `Too many active appointments (max ${MAX_ACTIVE_APPOINTMENTS})`,
      ErrorCode.APPOINTMENT_LIMIT,
    );
  }

  try {
    const created = await Appointment.create({
      patientId,
      doctorId: doctor._id,
      clinicId: doctor.clinicId,
      date: input.date,
      startTime: input.startTime,
      endTime,
      status: 'BOOKED',
    });
    return toAppointmentDTO(created);
  } catch (error) {
    if ((error as { code?: number }).code === 11000) {
      // R6 — the partial unique index is the final arbiter under concurrency.
      throw AppError.conflict('This slot has just been taken', ErrorCode.SLOT_TAKEN);
    }
    throw error;
  }
}

export async function listMyAppointments(
  patientId: string,
  filters: { status?: string; page: number; limit: number },
): Promise<{
  data: (AppointmentDTO & { doctorName: string | null })[];
  meta: PageMeta;
}> {
  const filter: Record<string, unknown> = { patientId }; // R4 — always scoped to the caller
  if (filters.status) filter.status = filters.status;

  const [items, total] = await Promise.all([
    Appointment.find(filter)
      .sort({ date: -1, startTime: -1 })
      .skip((filters.page - 1) * filters.limit)
      .limit(filters.limit)
      .lean(),
    Appointment.countDocuments(filter),
  ]);

  const ids = [...new Set(items.map((a) => a.doctorId.toString()))];
  const doctors = await Doctor.find({ _id: { $in: ids } }).select({ fullName: 1 }).lean();
  const doctorMap = new Map(doctors.map((d) => [d._id.toString(), d.fullName]));

  return {
    data: items.map((a) => ({
      ...toAppointmentDTO(a as IAppointment & { _id: Types.ObjectId }),
      doctorName: doctorMap.get(a.doctorId.toString()) ?? null,
    })),
    meta: pageMeta(total, filters.page, filters.limit),
  };
}

/** US05 — owner cancels a BOOKED, future appointment. Others' objects are 404. */
export async function cancelAppointment(patientId: string, appointmentId: string): Promise<void> {
  const appt = await Appointment.findOne({ _id: appointmentId, patientId });
  if (!appt) throw AppError.notFound('Appointment not found'); // R4: existence never revealed
  if (appt.status !== 'BOOKED') {
    throw AppError.conflict('Only a booked appointment can be cancelled', ErrorCode.INVALID_STATUS_TRANSITION);
  }

  const clinic = await Clinic.findById(appt.clinicId).lean();
  const timezone = clinic?.timezone ?? 'Africa/Ouagadougou';
  const today = zonedDay(now(), timezone);
  if (appt.date < today || (appt.date === today && hhmmToMinutes(appt.startTime) <= zonedMinutes(now(), timezone))) {
    throw AppError.conflict('This appointment has already passed', ErrorCode.APPOINTMENT_IN_PAST);
  }

  appt.status = 'CANCELLED';
  appt.cancelledAt = now();
  await appt.save(); // leaves the R6 partial index → the slot becomes free again
}

/** US16 — the concerned doctor marks an appointment DONE or NO_SHOW. */
export async function doctorPatchStatus(
  user: { id: string; doctorId: string | null },
  appointmentId: string,
  status: 'DONE' | 'NO_SHOW',
): Promise<AppointmentDTO> {
  const appt = await Appointment.findById(appointmentId);
  if (!appt) throw AppError.notFound('Appointment not found');
  if (!user.doctorId || appt.doctorId.toString() !== user.doctorId) {
    throw AppError.forbidden('You can only manage your own appointments'); // R9
  }
  if (appt.status !== 'BOOKED') {
    throw AppError.conflict(
      `Transition ${appt.status} → ${status} is not allowed`,
      ErrorCode.INVALID_STATUS_TRANSITION,
    );
  }
  appt.status = status;
  await appt.save();
  return toAppointmentDTO(appt);
}

/** Reception "Arrivées" screen (US14): the day's appointments of ONE clinic. */
export async function listClinicDay(
  clinicId: string,
  date: string,
  page: number,
  limit: number,
): Promise<{ data: unknown[]; meta: PageMeta }> {
  const filter = { clinicId, date };
  const [items, total] = await Promise.all([
    Appointment.find(filter)
      .sort({ startTime: 1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate<{ patientId: { name: string } }>('patientId', 'name')
      .populate<{ doctorId: { fullName: string } }>('doctorId', 'fullName')
      .lean(),
    Appointment.countDocuments(filter),
  ]);

  return {
    data: items.map((a) => ({
      id: a._id.toString(),
      date: a.date,
      startTime: a.startTime,
      endTime: a.endTime,
      status: a.status,
      patientName: (a.patientId as unknown as { name: string })?.name ?? 'Patient',
      doctorName: (a.doctorId as unknown as { fullName: string })?.fullName ?? null,
      checkedIn: Boolean(a.qrUsedAt),
    })),
    meta: pageMeta(total, page, limit),
  };
}

// ---------------- R14 — signed, short-lived, single-use QR ----------------

export interface QrPayload {
  scope: 'checkin';
  aid: string;
  cid: string;
}

export async function signCheckInQr(appointment: IAppointment & { _id: Types.ObjectId }): Promise<{
  token: string;
  expiresInMinutes: number;
}> {
  const token = await new SignJWT({ scope: 'checkin', aid: appointment._id.toString(), cid: appointment.clinicId.toString() })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(qrSecret());
  return { token, expiresInMinutes: 5 };
}

export async function verifyCheckInQr(token: string): Promise<QrPayload> {
  try {
    const { payload } = await jwtVerify(token, qrSecret());
    if (payload.scope !== 'checkin') throw new Error('bad scope');
    return { scope: 'checkin', aid: String(payload.aid), cid: String(payload.cid) };
  } catch {
    throw new AppError(401, ErrorCode.INVALID_QR, 'Invalid or expired QR token');
  }
}

/** US19 support: the patient's QR screen — appointment must exist, be theirs and still BOOKED. */
export async function qrForOwnAppointment(patientId: string, appointmentId: string) {
  const appt = (await Appointment.findOne({ _id: appointmentId, patientId }).lean()) as
    | (IAppointment & { _id: Types.ObjectId })
    | null;
  if (!appt) throw AppError.notFound('Appointment not found'); // R4
  if (appt.status !== 'BOOKED') {
    throw AppError.conflict('Only a booked appointment has a check-in QR', ErrorCode.INVALID_STATUS_TRANSITION);
  }
  return { appointment: toAppointmentDTO(appt), ...(await signCheckInQr(appt)) };
}

export function isToday(dateStr: string, timezone: string): boolean {
  return dateStr === zonedDay(now(), timezone) && weekdayOfDate(dateStr) >= 0;
}
