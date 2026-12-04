import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import type { Error as MongooseError } from 'mongoose';

import { logger } from './logger.js';
import { AppError, ErrorCode } from './errors.js';

export function notFoundHandler(req: Request, res: Response): void {
  res.status(404).json({
    error: {
      code: ErrorCode.NOT_FOUND,
      message: `No route for ${req.method} ${req.originalUrl}`,
      requestId: req.id,
    },
  });
}

// Express 5 forwards rejected promises from async handlers here.
export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
  if (res.headersSent) return;

  let statusCode = 500;
  let code: ErrorCode = ErrorCode.INTERNAL;
  let message = 'Something went wrong on our side';
  let details: unknown;

  if (err instanceof AppError) {
    statusCode = err.statusCode;
    code = err.code;
    message = err.message;
    details = err.details;
  } else if (err instanceof ZodError) {
    // Defence in depth: a ZodError that bypassed a validate() middleware.
    statusCode = 422;
    code = ErrorCode.VALIDATION;
    message = 'Invalid request data';
    details = err.issues.map((i) => ({ field: i.path.map(String).join('.'), message: i.message }));
  } else if (err instanceof Error && (err as MongooseError).name === 'CastError') {
    // Malformed ObjectId in a path — treat as "does not exist" (never leak why).
    statusCode = 404;
    code = ErrorCode.NOT_FOUND;
    message = 'Resource not found';
  } else if (err instanceof Error && (err as { code?: number }).code === 11000) {
    // MongoDB duplicate key (cahier R1: convert E11000 into 409 Conflict).
    statusCode = 409;
    code = ErrorCode.CONFLICT;
    message = 'Resource already exists';
  }

  if (statusCode >= 500) {
    logger.error({ requestId: req.id, err }, '[api] unexpected error');
  }

  res.status(statusCode).json({
    error: {
      code,
      message,
      ...(details !== undefined ? { details } : {}),
      requestId: req.id,
    },
  });
}
