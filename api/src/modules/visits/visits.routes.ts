import { Router } from 'express';
import { z } from 'zod';

import { authenticate } from '../../shared/authenticate.js';
import { authorize } from '../../shared/authorize.js';
import { validate } from '../../shared/validate.js';
import { listQuerySchema } from '../../shared/pagination.js';
import type { Request, Response } from 'express';
import { AppError } from '../../shared/errors.js';
import { myVisits } from './visits.service.js';

// GET /api/v1/patients/me/visits — US10.
const router = Router();
router.use(authenticate);

const visitsQuerySchema = z.object({ query: listQuerySchema });

router.get('/me/visits', authorize('PATIENT'), validate(visitsQuerySchema), async (req: Request, res: Response): Promise<void> => {
  if (!req.user) throw AppError.unauthorized();
  const { page, limit } = res.locals.validated!.query as unknown as { page: number; limit: number };
  res.json(await myVisits(req.user.id, page, limit));
});

export default router;
