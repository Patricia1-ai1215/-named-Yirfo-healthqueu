import { Schema, model, type Types } from 'mongoose';

export const APPOINTMENT_STATUSES = ['BOOKED', 'CANCELLED', 'DONE', 'NO_SHOW'] as const;
export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];

export interface IAppointment {
  patientId: Types.ObjectId;
  doctorId: Types.ObjectId;
  clinicId: Types.ObjectId;
  /** 'YYYY-MM-DD' in the clinic timezone (cahier section 6). */
  date: string;
  startTime: string;
  endTime: string;
  status: AppointmentStatus;
  cancelledAt?: Date | null;
  /** R14: set when the signed QR token has been consumed at the desk. */
  qrUsedAt?: Date | null;
  createdAt?: Date;
  updatedAt?: Date;
}

const appointmentSchema = new Schema<IAppointment>(
  {
    patientId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    doctorId: { type: Schema.Types.ObjectId, ref: 'Doctor', required: true },
    clinicId: { type: Schema.Types.ObjectId, ref: 'Clinic', required: true },
    date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    startTime: { type: String, required: true, match: /^([01]\d|2[0-3]):[0-5]\d$/ },
    endTime: { type: String, required: true, match: /^([01]\d|2[0-3]):[0-5]\d$/ },
    status: { type: String, enum: [...APPOINTMENT_STATUSES], required: true, default: 'BOOKED' },
    cancelledAt: { type: Date, default: null },
    qrUsedAt: { type: Date, default: null },
  },
  { timestamps: true },
);

// R6 — "Créneau réservé une seule fois": partial unique index. A cancelled
// appointment leaves the index, so the slot becomes bookable again.
appointmentSchema.index(
  { doctorId: 1, date: 1, startTime: 1 },
  { unique: true, name: 'uniq_booked_slot', partialFilterExpression: { status: 'BOOKED' } },
);
// Query indexes from the cahier section 6.
appointmentSchema.index({ patientId: 1, date: 1 });
appointmentSchema.index({ doctorId: 1, date: 1 });
appointmentSchema.index({ clinicId: 1, date: 1 });

export const Appointment = model<IAppointment>('Appointment', appointmentSchema);
