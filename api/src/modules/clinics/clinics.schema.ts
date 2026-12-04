import { z } from 'zod';

import { listQuerySchema } from '../../shared/pagination.js';

export const listClinicsSchema = z.object({
  query: listQuerySchema.extend({
    q: z.string().trim().min(1).max(80).optional(),
    city: z.string().trim().min(1).max(80).optional(),
  }),
});

export const clinicIdParamSchema = z.object({
  params: z.object({
    id: z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid clinic id'),
  }),
});
