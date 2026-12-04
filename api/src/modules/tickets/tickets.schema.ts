import { z } from 'zod';

import { listQuerySchema } from '../../shared/pagination.js';

const id24 = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid id');

export const clinicParamSchema = z.object({
  params: z.object({ id: id24 }),
});

export const myTicketQuerySchema = z.object({
  query: z.object({
    clinicId: id24.optional(),
  }),
});

export const ticketIdParamSchema = z.object({
  params: z.object({ id: id24 }),
});

export const callNextSchema = z.object({
  params: z.object({ id: id24 }),
  body: z.object({
    doctorId: id24.optional(),
  }),
});

export const queuePauseSchema = z.object({
  params: z.object({ id: id24 }),
  body: z.object({
    paused: z.boolean(),
    reason: z.string().trim().min(2).max(120).optional(),
  }),
});

export const walkInSchema = z.object({
  params: z.object({ id: id24 }),
  body: z.object({
    fullName: z.string().trim().min(2, 'Full name is required').max(80),
    phone: z.string().trim().min(8).max(20).optional(),
  }),
});

export const queueListSchema = z.object({
  params: z.object({ id: id24 }),
  query: listQuerySchema,
});

export const auditLogsSchema = z.object({
  params: z.object({ id: id24 }),
  query: listQuerySchema.extend({
    action: z.string().trim().min(2).max(40).optional(),
  }),
});

export const clinicDayAppointmentsSchema = z.object({
  params: z.object({ id: id24 }),
  query: listQuerySchema.extend({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'date must be YYYY-MM-DD'),
  }),
});
