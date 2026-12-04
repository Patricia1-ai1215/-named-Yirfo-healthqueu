import { z } from 'zod';

import { HHMM_PATTERN } from '../../shared/clock.js';

const scheduleWindow = z.object({
  weekday: z.number().int().min(0).max(6),
  start: z.string().regex(HHMM_PATTERN, 'start must be HH:MM'),
  end: z.string().regex(HHMM_PATTERN, 'end must be HH:MM'),
});

export const doctorDayQuerySchema = z.object({});

export const bulkStatusSchema = z.object({
  body: z.object({
    items: z
      .array(
        z.object({
          type: z.enum(['APPOINTMENT', 'TICKET']),
          id: z.string().regex(/^[0-9a-fA-F]{24}$/),
          status: z.enum(['DONE', 'NO_SHOW']),
        }),
      )
      .min(1)
      .max(50, 'At most 50 items per request'),
  }),
});

export const undoBatchSchema = z.object({
  params: z.object({
    id: z.string().min(10).max(64),
  }),
});

export const historySchema = z.object({
  query: z.object({
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'from must be YYYY-MM-DD'),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'to must be YYYY-MM-DD'),
    page: z.coerce.number().int().min(1).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  }),
});

export const historySummarySchema = z.object({
  query: z.object({
    range: z.enum(['7', '30', 'month']).default('7'),
  }),
});

export { scheduleWindow };
