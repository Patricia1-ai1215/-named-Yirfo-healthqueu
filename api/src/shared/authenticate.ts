import type { NextFunction, Request, Response } from 'express';
import { jwtVerify } from 'jose';

import { env } from '../config/env.js';
import { User } from '../modules/auth/user.model.js';
import { AppError } from './errors.js';

const accessSecret = new TextEncoder().encode(env.JWT_ACCESS_SECRET);

/**
 * Verifies the Bearer access token, then loads the user fresh from the DB.
 * The database read is what makes "deactivate account" take effect within
 * seconds instead of waiting out the token TTL (cahier rule R17).
 */
export async function authenticate(req: Request, _res: Response, next: NextFunction): Promise<void> {
  const [scheme, token] = (req.headers.authorization ?? '').split(' ');
  if (scheme !== 'Bearer' || !token) {
    return next(AppError.unauthorized());
  }

  let userId: string;
  try {
    const { payload } = await jwtVerify(token, accessSecret);
    userId = String(payload.sub);
  } catch {
    return next(AppError.unauthorized('Invalid or expired access token'));
  }

  const user = await User.findById(userId);
  if (!user || !user.isActive) {
    return next(AppError.unauthorized('Session no longer valid'));
  }

  req.user = {
    id: user._id.toString(),
    role: user.role,
    clinicId: user.clinicId?.toString() ?? null,
    doctorId: user.doctorId?.toString() ?? null,
    mustChangePassword: user.mustChangePassword,
  };
  next();
}
