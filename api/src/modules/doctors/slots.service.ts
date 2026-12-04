import type { Types } from 'mongoose';

import { AppError, ErrorCode } from '../../shared/errors.js';
import {
  hhmmToMinutes,
  minutesToHHMM,
  now,
  weekdayOfDate,
  zonedDay,
  zonedMinutes,
} from '../../shared/clock.js';
import { Clinic } from '../clinics/clinic.model.js';
import { Appointment } from '../appointments/appointment.model.js';
import { Doctor, type IDoctor } from './doctor.model.js';

export interface SlotDTO {
  startTime: string;
  endTime: string;
  available: boolean;
}

/**
 * US03 — the server computes the free slots of a doctor for one date from the
 * doctor's planning (weekday windows + slotMinutes), minus BOOKED appointments
 * (cahier section 4.2 "Rendez-vous").
 *
 * The caller must already have validated that the doctor belongs to the
 * clinic path (404 otherwise — existence never revealed across clinics).
 */
export async function listSlots(clinicId: string, doctorId: string, date: string): Promise<{
  doctorId: string;
  date: string;
  slotMinutes: number;
  slots: SlotDTO[];
}> {
  const doctor = (await Doctor.findOne({ _id: doctorId, clinicId }).lean()) as
    | (IDoctor & { _id: Types.ObjectId })
    | null;
  if (!doctor) throw AppError.notFound('Doctor not found');

  const clinic = await Clinic.findById(clinicId).lean();
  const timezone = clinic?.timezone ?? 'Africa/Ouagadougou';

  const weekday = weekdayOfDate(date);
  const windows = doctor.schedule.filter((s) => s.weekday === weekday);

  const bookedStarts = new Set(
    (
      await Appointment.find({ doctorId, date, status: 'BOOKED' })
        .select({ startTime: 1, _id: 0 })
        .lean()
    ).map((a) => a.startTime),
  );

  const today = zonedDay(now(), timezone);
  const todayMinutes = zonedMinutes(now(), timezone);
  const slotMinutes = doctor.slotMinutes;

  const slots: SlotDTO[] = [];
  for (const window of windows) {
    const startMin = hhmmToMinutes(window.start);
    const endMin = hhmmToMinutes(window.end);
    for (let t = startMin; t + slotMinutes <= endMin; t += slotMinutes) {
      const startTime = minutesToHHMM(t);
      let available = !bookedStarts.has(startTime);
      if (date < today) available = false;
      else if (date === today && t <= todayMinutes) available = false; // strictly future (R7)
      slots.push({ startTime, endTime: minutesToHHMM(t + slotMinutes), available });
    }
  }

  slots.sort((a, b) => a.startTime.localeCompare(b.startTime));
  return { doctorId, date, slotMinutes, slots };
}

/**
 * Shared R7 validation used by booking: the requested start must fall exactly
 * on the slot grid of one of the doctor's windows for that weekday.
 * Returns the computed endTime in 'HH:MM'.
 */
export function resolveBookableWindow(
  doctor: IDoctor,
  date: string,
  startTime: string,
): string {
  const weekday = weekdayOfDate(date);
  const start = hhmmToMinutes(startTime);
  const slot = doctor.slotMinutes;

  const fits = doctor.schedule.some((w) => {
    if (w.weekday !== weekday) return false;
    const ws = hhmmToMinutes(w.start);
    const we = hhmmToMinutes(w.end);
    return start >= ws && start + slot <= we && (start - ws) % slot === 0;
  });

  if (!fits) {
    throw new AppError(
      422,
      ErrorCode.OUT_OF_SCHEDULE,
      'The requested time is outside the doctor schedule or not aligned on the slot grid',
    );
  }
  return minutesToHHMM(start + slot);
}
