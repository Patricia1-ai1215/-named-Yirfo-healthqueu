import { Schema, model, type Types } from 'mongoose';

/** Section 26 — image upload tracking; PENDING uploads are garbage collected. */
export interface IUpload {
  clinicId: Types.ObjectId;
  kind: 'LOGO' | 'COVER';
  key: string;
  status: 'PENDING' | 'ACTIVE';
  createdBy: Types.ObjectId;
  createdAt: Date;
}

const uploadSchema = new Schema<IUpload>(
  {
    clinicId: { type: Schema.Types.ObjectId, ref: 'Clinic', required: true },
    kind: { type: String, enum: ['LOGO', 'COVER'], required: true },
    key: { type: String, required: true },
    status: { type: String, enum: ['PENDING', 'ACTIVE'], required: true, default: 'PENDING' },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    createdAt: { type: Date, default: () => new Date() },
  },
  { timestamps: false },
);

uploadSchema.index({ clinicId: 1, createdAt: -1 });
// R29 — sweep never-confirmed uploads; document cleanup after 24 h via TTL.
uploadSchema.index({ createdAt: 1 }, { expireAfterSeconds: 24 * 60 * 60 });

export const Upload = model<IUpload>('Upload', uploadSchema);
