import { Schema, model, type Types } from 'mongoose';

export interface IScheduleSlot {
  /** 0 = Sunday … 6 = Saturday */
  weekday: number;
  /** 'HH:MM' clinic-timezone bounds of the consultation window */
  start: string;
  end: string;
}

export interface IDoctor {
  clinicId: Types.ObjectId;
  /** Linked DOCTOR user account (created by ADMIN, cahier section 2). */
  userId?: Types.ObjectId | null;
  fullName: string;
  speciality: string;
  /** Length of one bookable slot in minutes — slots are server-computed (US03). */
  slotMinutes: number;
  schedule: IScheduleSlot[];
}

const scheduleSchema = new Schema<IScheduleSlot>(
  {
    weekday: { type: Number, required: true, min: 0, max: 6 },
    start: { type: String, required: true, match: /^([01]\d|2[0-3]):[0-5]\d$/ },
    end: { type: String, required: true, match: /^([01]\d|2[0-3]):[0-5]\d$/ },
  },
  { _id: false },
);

const doctorSchema = new Schema<IDoctor>(
  {
    clinicId: { type: Schema.Types.ObjectId, ref: 'Clinic', required: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    fullName: { type: String, required: true, trim: true, maxlength: 120 },
    speciality: { type: String, required: true, trim: true, maxlength: 80 },
    slotMinutes: { type: Number, default: 20, min: 5, max: 120 },
    schedule: { type: [scheduleSchema], default: [] },
  },
  { timestamps: true },
);

doctorSchema.index({ clinicId: 1 });

export const Doctor = model<IDoctor>('Doctor', doctorSchema);
