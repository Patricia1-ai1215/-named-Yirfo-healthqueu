import { Schema, model, type Types } from 'mongoose';

export interface IRefreshToken {
  userId: Types.ObjectId;
  /** Only the SHA-256 hash is stored: a DB leak must not leak usable tokens. */
  tokenHash: string;
  /** Sessions from one login belong to one family; reusing a revoked token
   *  revokes the whole family (cahier section 8.1 — reuse detection). */
  familyId: string;
  expiresAt: Date;
  revokedAt?: Date | null;
  replacedBy?: string | null;
}

const refreshTokenSchema = new Schema<IRefreshToken>(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    tokenHash: { type: String, required: true, unique: true },
    familyId: { type: String, required: true },
    expiresAt: {
      type: Date,
      required: true,
      // TTL index: MongoDB deletes expired sessions automatically.
      index: { expires: 0 },
    },
    revokedAt: { type: Date, default: null },
    replacedBy: { type: String, default: null },
  },
  { timestamps: true },
);

export const RefreshToken = model<IRefreshToken>('RefreshToken', refreshTokenSchema);
