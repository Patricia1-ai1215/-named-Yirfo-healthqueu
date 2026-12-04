import type { Role } from '../modules/auth/user.model.js';

/** Everything the rest of the API may know about the caller.
 *  Sourced from the verified token + a fresh database read — never from the
 *  client (cahier section 8.2). */
export interface AuthUser {
  id: string;
  role: Role;
  clinicId: string | null;
  doctorId: string | null;
  mustChangePassword: boolean;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      /** Set by the pino-http request-id generator. */
      id?: string;
      /** Set by authenticate middleware. */
      user?: AuthUser;
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Response {
      locals: {
        validated?: {
          body?: Record<string, unknown>;
          query?: Record<string, unknown>;
          params?: Record<string, unknown>;
        };
      };
    }
  }
}

export {};
