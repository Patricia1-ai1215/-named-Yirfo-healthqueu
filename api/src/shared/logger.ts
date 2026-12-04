import pino from 'pino';

import { env, isTest } from '../config/env.js';

// Structured JSON logs (cahier section 3.1: pino). Secrets and personal data
// must never appear here — pino-http redacts the Authorization header.
export const logger = pino({
  level: isTest ? 'silent' : env.LOG_LEVEL,
  base: { service: 'yirfo-healthqueue-api' },
});
