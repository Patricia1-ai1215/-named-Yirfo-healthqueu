import { Schema, model, type Types } from 'mongoose';

/**
 * 23.1 "Mot de passe oublié" — one-time reset token, stored hashed, valid
 * 15 minutes. The raw token is never persisted.
 */
export interface IPasswordReset {
  userId: Types.ObjectId;
  tokenHash: string;
  expiresAt: Date;
  usedAt: Date | null;
  createdAt: Date;
}

const passwordResetSchema = new Schema<IPasswordReset>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    tokenHash: { type: String, required: true, unique: true },
    expiresAt: { type: Date, required: true },
    usedAt: { type: Date, default: null },
    createdAt: { type: Date, default: () => new Date() },
  },
  { timestamps: false },
);

export const PasswordReset = model<IPasswordReset>('PasswordReset', passwordResetSchema);
