import { Schema, model, type Types } from 'mongoose';

export const ROLES = ['PATIENT', 'RECEPTIONIST', 'DOCTOR', 'ADMIN'] as const;
export type Role = (typeof ROLES)[number];

export interface IUser {
  name: string;
  email: string;
  passwordHash: string;
  role: Role;
  /** Staff only: which clinic they belong to (cahier section 6). */
  clinicId?: Types.ObjectId | null;
  /** DOCTOR only: link to the doctor profile (schedule, speciality). */
  doctorId?: Types.ObjectId | null;
  phone?: string | null;
  /** R17: set to false and every authenticated request stops working. */
  isActive: boolean;
  /** R19: staff accounts start with a temporary password. */
  mustChangePassword: boolean;
  /** Security counters — not returned by any endpoint (API3). */
  failedLogins: number;
  lockedUntil?: Date | null;
  createdBy?: string;
  /** Managed by `{ timestamps: true }`; declared so DTOs can read them. */
  createdAt?: Date;
  updatedAt?: Date;
}

const userSchema = new Schema<IUser>(
  {
    name: { type: String, required: true, trim: true, minlength: 2, maxlength: 60 },
    email: {
      type: String,
      required: true,
      unique: true, // unique index (cahier section 6)
      lowercase: true,
      trim: true,
    },
    passwordHash: { type: String, required: true },
    role: { type: String, enum: [...ROLES], required: true },
    clinicId: { type: Schema.Types.ObjectId, ref: 'Clinic', default: null },
    doctorId: { type: Schema.Types.ObjectId, ref: 'Doctor', default: null },
    phone: { type: String, trim: true, maxlength: 20, default: null },
    isActive: { type: Boolean, default: true },
    mustChangePassword: { type: Boolean, default: false },
    failedLogins: { type: Number, default: 0, select: false },
    lockedUntil: { type: Date, default: null, select: false },
    createdBy: { type: String, default: 'public-register' },
  },
  { timestamps: true },
);

export const User = model<IUser>('User', userSchema);
