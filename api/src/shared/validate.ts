import type { NextFunction, Request, Response } from 'express';
import type { ZodTypeAny } from 'zod';

import { AppError } from './errors.js';

/**
 * Generic Zod validation middleware (cahier section 3.1: Zod for body, query
 * AND params; unknown fields are stripped by the schemas themselves — that is
 * the mass-assignment defence, OWASP API3).
 *
 * Parsed data is stored on res.locals.validated; controllers read it from
 * there. We never assign back to req.query (read-only in Express 5).
 */
export function validate(schema: ZodTypeAny) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const result = schema.safeParse({
      body: req.body ?? {},
      query: req.query ?? {},
      params: req.params ?? {},
    });

    if (!result.success) {
      const details = result.error.issues.map((issue) => ({
        field: issue.path.map(String).join('.'),
        message: issue.message,
      }));
      return next(AppError.validation('Invalid request data', details));
    }

    res.locals.validated = result.data;
    next();
  };
}
