import { Schema, model, type Types } from 'mongoose';

export const TICKET_STATUSES = ['WAITING', 'CALLED', 'DONE', 'CANCELLED'] as const;
export type TicketStatus = (typeof TICKET_STATUSES)[number];

export const TICKET_SOURCES = ['APP', 'DESK'] as const;
export type TicketSource = (typeof TICKET_SOURCES)[number];

export const CANCEL_REASONS = ['PATIENT_CANCELLED', 'ABSENT'] as const;
export type CancelReason = (typeof CANCEL_REASONS)[number];

export interface IQueueTicket {
  clinicId: Types.ObjectId;
  /** Null for DESK walk-in tickets (R10). */
  patientId: Types.ObjectId | null;
  /** 'YYYY-MM-DD' in the clinic timezone (cahier section 6). */
  day: string;
  /** Server-issued strict sequence per clinic+day (R2). */
  number: number;
  status: TicketStatus;
  /** true for WAITING and CALLED — drives the partial unique indexes. */
  isActive: boolean;
  source: TicketSource;
  /** R10 walk-in fields. */
  walkInName?: string | null;
  walkInPhone?: string | null;
  /** Set by call-next (optional doctorId) or check-in. */
  doctorId?: Types.ObjectId | null;
  /** Set when the ticket comes from an appointment check-in. */
  appointmentId?: Types.ObjectId | null;
  calledAt?: Date | null;
  calledBy?: Types.ObjectId | null;
  doneAt?: Date | null;
  cancelReason?: CancelReason | null;
  /** R11 audit fields. */
  revertedAt?: Date | null;
  recallCount: number;
  createdAt?: Date;
  updatedAt?: Date;
}

const queueTicketSchema = new Schema<IQueueTicket>(
  {
    clinicId: { type: Schema.Types.ObjectId, ref: 'Clinic', required: true },
    patientId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    day: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    number: { type: Number, required: true, min: 1 },
    status: { type: String, enum: [...TICKET_STATUSES], required: true, default: 'WAITING' },
    isActive: { type: Boolean, required: true, default: true },
    source: { type: String, enum: [...TICKET_SOURCES], required: true, default: 'APP' },
    walkInName: { type: String, trim: true, maxlength: 80, default: null },
    walkInPhone: { type: String, trim: true, maxlength: 20, default: null },
    doctorId: { type: Schema.Types.ObjectId, ref: 'Doctor', default: null },
    appointmentId: { type: Schema.Types.ObjectId, ref: 'Appointment', default: null },
    calledAt: { type: Date, default: null },
    calledBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    doneAt: { type: Date, default: null },
    cancelReason: { type: String, enum: [...CANCEL_REASONS, null], default: null },
    revertedAt: { type: Date, default: null },
    recallCount: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true },
);

// R1 — "Un seul ticket actif par patient et par clinique". Partial unique index;
// E11000 is converted to 409 by the service. Desk tickets (patientId null)
// are excluded from this index via the $type filter.
queueTicketSchema.index(
  { patientId: 1, clinicId: 1 },
  {
    unique: true,
    name: 'uniq_active_patient_clinic',
    partialFilterExpression: { isActive: true, patientId: { $type: 'objectId' } },
  },
);

// R2 — strict queue order, unique sequence per clinic+day.
queueTicketSchema.index({ clinicId: 1, day: 1, number: 1 }, { unique: true, name: 'uniq_clinic_day_number' });
// Fast "next WAITING" lookup, sorted call (R3).
queueTicketSchema.index({ clinicId: 1, day: 1, status: 1, number: 1 });

// R10 — one ACTIVE walk-in ticket per phone per clinic (uniqueness cannot be
// guaranteed without a phone: documented limit, cahier R10).
queueTicketSchema.index(
  { clinicId: 1, walkInPhone: 1 },
  {
    unique: true,
    name: 'uniq_active_walkin_phone',
    partialFilterExpression: { isActive: true, walkInPhone: { $type: 'string' } },
  },
);

// R14 — one ACTIVE ticket per appointment (QR/check-in single use).
queueTicketSchema.index(
  { appointmentId: 1 },
  {
    unique: true,
    name: 'uniq_active_appointment',
    partialFilterExpression: { isActive: true, appointmentId: { $type: 'objectId' } },
  },
);

export const QueueTicket = model<IQueueTicket>('QueueTicket', queueTicketSchema);

/** R2 — atomic per-clinic-per-day sequence counter (counters collection). */
interface ICounter {
  _id: string;
  seq: number;
}

const counterSchema = new Schema<ICounter>(
  {
    _id: { type: String, required: true },
    seq: { type: Number, required: true, default: 0 },
  },
  { timestamps: false, versionKey: false },
);

export const Counter = model<ICounter>('Counter', counterSchema);
