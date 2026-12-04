import { z } from 'zod';

import { listQuerySchema } from '../../shared/pagination.js';
import { HHMM_PATTERN } from '../../shared/clock.js';

export const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

const id24 = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid id');

export const slotsQuerySchema = z.object({
  params: z.object({
    id: id24, // clinic
    did: id24, // doctor
  }),
  query: z.object({
    date: z.string().regex(DAY_PATTERN, 'date must be YYYY-MM-DD'),
  }),
});

export const createAppointmentSchema = z.object({
  body: z.object({
    doctorId: id24,
    date: z.string().regex(DAY_PATTERN, 'date must be YYYY-MM-DD'),
    startTime: z.string().regex(HHMM_PATTERN, 'startTime must be HH:MM'),
  }),
});

export const myAppointmentsSchema = z.object({
  query: listQuerySchema.extend({
    status: z.enum(['BOOKED', 'CANCELLED', 'DONE', 'NO_SHOW']).optional(),
  }),
});

export const appointmentIdParamSchema = z.object({
  params: z.object({ id: id24 }),
});

export const patchAppointmentStatusSchema = z.object({
  params: z.object({ id: id24 }),
  body: z.object({
    status: z.enum(['DONE', 'NO_SHOW']),
  }),
});

export const qrParamSchema = z.object({
  params: z.object({ id: id24 }),
});

export const qrCheckInSchema = z.object({
  params: z.object({ id: id24 }), // clinic
  body: z.object({
    token: z.string().min(20).max(2048),
  }),
});

export const checkInSchema = z.object({
  params: z.object({
    id: id24, // clinic
    aid: id24, // appointment
  }),
});
