import { Schema, model, type Types } from 'mongoose';

export interface IOpeningHours {
  /** 0 = Sunday … 6 = Saturday */
  weekday: number;
  /** 'HH:MM' in the clinic's timezone */
  open: string;
  close: string;
}

export interface IClinic {
  name: string;
  address: string;
  city: string;
  /** Ticket availability is judged in THIS timezone (cahier R8). */
  timezone: string;
  openingHours: IOpeningHours[];
  /** Default wait-estimate duration until enough DONE consultations exist. */
  avgConsultationMinutesDefault: number;
  /** R12: queue pause for lunch or outage, with a reason shown to patients. */
  queuePaused: boolean;
  pausedReason?: string | null;
  /** v1.5: images are uploaded to S3; only public URLs live here. */
  logoUrl?: string | null;
  coverUrl?: string | null;
}

const openingHoursSchema = new Schema<IOpeningHours>(
  {
    weekday: { type: Number, required: true, min: 0, max: 6 },
    open: { type: String, required: true, match: /^([01]\d|2[0-3]):[0-5]\d$/ },
    close: { type: String, required: true, match: /^([01]\d|2[0-3]):[0-5]\d$/ },
  },
  { _id: false },
);

const clinicSchema = new Schema<IClinic>(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    address: { type: String, required: true, trim: true, maxlength: 200 },
    city: { type: String, required: true, trim: true, maxlength: 80 },
    timezone: { type: String, required: true, default: 'Africa/Ouagadougou' },
    openingHours: { type: [openingHoursSchema], default: [] },
    avgConsultationMinutesDefault: { type: Number, default: 10, min: 1, max: 240 },
    queuePaused: { type: Boolean, default: false },
    pausedReason: { type: String, default: null, maxlength: 120 },
    logoUrl: { type: String, default: null },
    coverUrl: { type: String, default: null },
  },
  { timestamps: true },
);

// Search contract from the cahier (section 6): index on city, text on name.
clinicSchema.index({ city: 1 });
clinicSchema.index({ name: 'text' });

export const Clinic = model<IClinic>('Clinic', clinicSchema);

export interface ClinicIdRow {
  _id: Types.ObjectId;
}
