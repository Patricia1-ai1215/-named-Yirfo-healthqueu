import crypto from 'node:crypto';

import argon2 from 'argon2';

import { AppError, ErrorCode } from '../../shared/errors.js';
import { hashToken, revokeAllForUser } from './token.service.js';
import { PasswordReset } from './password-reset.model.js';
import { User } from './user.model.js';

const RESET_TTL_MS = 15 * 60 * 1000; // 23.1: usable for 15 minutes

/**
 * US36 — forgot password. The response NEVER reveals whether the email
 * exists (same message, always 202). In NODE_ENV=test the raw token is
 * returned so the integration suite can exercise the full cycle.
 */
export async function forgotPassword(email: string): Promise<{ resetToken?: string }> {
  const user = await User.findOne({ email });
  if (user) {
    await PasswordReset.updateMany({ userId: user._id, usedAt: null }, { $set: { usedAt: new Date() } });
    const raw = crypto.randomBytes(32).toString('base64url');
    await PasswordReset.create({
      userId: user._id,
      tokenHash: hashToken(raw),
      expiresAt: new Date(Date.now() + RESET_TTL_MS),
    });
    if (process.env.NODE_ENV === 'test') return { resetToken: raw };
  }
  return {};
}

export async function resetPassword(token: string, newPassword: string): Promise<void> {
  const stored = await PasswordReset.findOne({ tokenHash: hashToken(token) });
  if (!stored || stored.usedAt || stored.expiresAt.getTime() <= Date.now()) {
    throw new AppError(401, ErrorCode.INVALID_RESET_TOKEN, 'Invalid or expired reset token');
  }

  const user = await User.findById(stored.userId);
  if (!user || !user.isActive) {
    throw new AppError(401, ErrorCode.INVALID_RESET_TOKEN, 'Invalid or expired reset token');
  }

  user.passwordHash = await argon2.hash(newPassword, { type: argon2.argon2id });
  user.mustChangePassword = false;
  user.failedLogins = 0;
  user.lockedUntil = null;
  await user.save();

  stored.usedAt = new Date();
  await stored.save();

  // Changing credentials invalidates every existing session.
  await revokeAllForUser(user._id.toString());
}
