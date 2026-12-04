/**
 * One error class and one error envelope for the whole API
 * (cahier section 7: { error: { code, message, details?, requestId } }).
 * Status codes follow section 5: 409 business conflict, 422 validation,
 * 403 role/clinic forbidden, 404 not found (existence never revealed).
 */
export const ErrorCode = {
  VALIDATION: 'VALIDATION_ERROR',
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  EMAIL_TAKEN: 'EMAIL_TAKEN',
  UNAUTHORIZED: 'UNAUTHORIZED',
  INVALID_REFRESH: 'INVALID_REFRESH_TOKEN',
  SESSION_REUSED: 'SESSION_REUSED',
  ACCOUNT_LOCKED: 'ACCOUNT_LOCKED',
  ACCOUNT_DISABLED: 'ACCOUNT_DISABLED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  RATE_LIMITED: 'RATE_LIMITED',
  INTERNAL: 'INTERNAL_ERROR',

  // ---- Domain codes (cahier section 5: 409 business conflict, 422 validation) ----
  CLINIC_CLOSED: 'CLINIC_CLOSED',
  QUEUE_PAUSED: 'QUEUE_PAUSED',
  QUEUE_EMPTY: 'QUEUE_EMPTY',
  TICKET_ALREADY_ACTIVE: 'TICKET_ALREADY_ACTIVE',
  NO_ACTIVE_TICKET: 'NO_ACTIVE_TICKET',
  INVALID_TICKET_STATUS: 'INVALID_TICKET_STATUS',
  SLOT_TAKEN: 'SLOT_TAKEN',
  SLOT_IN_PAST: 'SLOT_IN_PAST',
  OUT_OF_SCHEDULE: 'OUT_OF_SCHEDULE',
  APPOINTMENT_OVERLAP: 'APPOINTMENT_OVERLAP',
  APPOINTMENT_LIMIT: 'APPOINTMENT_LIMIT',
  APPOINTMENT_IN_PAST: 'APPOINTMENT_IN_PAST',
  INVALID_STATUS_TRANSITION: 'INVALID_STATUS_TRANSITION',
  PAST_DATE: 'PAST_DATE',
  WALK_IN_PHONE_TAKEN: 'WALK_IN_PHONE_TAKEN',
  ALREADY_CHECKED_IN: 'ALREADY_CHECKED_IN',
  NOT_TODAY: 'NOT_TODAY',
  REVERT_WINDOW_EXPIRED: 'REVERT_WINDOW_EXPIRED',
  BATCH_WINDOW_EXPIRED: 'BATCH_WINDOW_EXPIRED',
  INVALID_QR: 'INVALID_QR',
  INVALID_RESET_TOKEN: 'INVALID_RESET_TOKEN',
  LAST_ADMIN: 'LAST_ADMIN',
  DOCTOR_PROFILE_MISSING: 'DOCTOR_PROFILE_MISSING',
  PERIOD_TOO_LONG: 'PERIOD_TOO_LONG',
  S3_NOT_CONFIGURED: 'S3_NOT_CONFIGURED',
  INVALID_IMAGE: 'INVALID_IMAGE',
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

export class AppError extends Error {
  readonly statusCode: number;
  readonly code: ErrorCode;
  readonly details?: unknown;

  constructor(statusCode: number, code: ErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }

  static validation(message = 'Invalid request data', details?: unknown): AppError {
    return new AppError(422, ErrorCode.VALIDATION, message, details);
  }

  static invalidCredentials(): AppError {
    // Spec 23.1: the message must be identical for unknown email and wrong password.
    return new AppError(401, ErrorCode.INVALID_CREDENTIALS, 'Email or password is incorrect');
  }

  static emailTaken(): AppError {
    return new AppError(409, ErrorCode.EMAIL_TAKEN, 'This email is already registered');
  }

  static unauthorized(message = 'Authentication required', code: ErrorCode = ErrorCode.UNAUTHORIZED): AppError {
    return new AppError(401, code, message);
  }

  static forbidden(message = 'You are not allowed to perform this action'): AppError {
    return new AppError(403, ErrorCode.FORBIDDEN, message);
  }

  static notFound(message = 'Resource not found'): AppError {
    return new AppError(404, ErrorCode.NOT_FOUND, message);
  }

  static conflict(message: string, code: ErrorCode = ErrorCode.CONFLICT): AppError {
    return new AppError(409, code, message);
  }

  static tooMany(message = 'Too many requests, slow down'): AppError {
    return new AppError(429, ErrorCode.RATE_LIMITED, message);
  }
}
