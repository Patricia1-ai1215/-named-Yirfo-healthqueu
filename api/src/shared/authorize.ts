import type { NextFunction, Request, Response } from 'express';

import { AppError } from './errors.js';
import type { Role } from '../modules/auth/user.model.js';

/**
 * Role gate (cahier rule R5 / OWASP API5). Usage:
 *   authorize('RECEPTIONIST')            — exact roles allowed
 *   authorize()                          — any authenticated user
 */
export function authorize(...roles: Role[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) return next(AppError.unauthorized());
    if (roles.length > 0 && !roles.includes(req.user.role)) return next(AppError.forbidden());
    next();
  };
}

/**
 * Clinic scoping for staff routes (R5: "a receptionist of clinic A must not be
 * able to do anything on clinic B"). The clinic id comes from :id in the path.
 * Place AFTER authorize(...) in the middleware chain.
 */
export function authorizeClinicScope(paramName = 'id') {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const user = req.user;
    if (!user) return next(AppError.unauthorized());

    const targetClinicId = req.params[paramName];
    const staffRoles: Role[] = ['RECEPTIONIST', 'DOCTOR'];
    if (staffRoles.includes(user.role) && user.clinicId !== targetClinicId) {
      return next(AppError.forbidden('You can only act within your own clinic'));
    }
    next();
  };
}
