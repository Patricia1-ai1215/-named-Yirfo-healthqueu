import { Router } from 'express';

import { authenticate } from '../../shared/authenticate.js';
import { authorize } from '../../shared/authorize.js';
import { validate } from '../../shared/validate.js';
import * as controller from './doctors.controller.js';
import {
  bulkStatusSchema,
  doctorDayQuerySchema,
  historySchema,
  historySummarySchema,
  undoBatchSchema,
} from './doctors.schema.js';

// Mounted under /api/v1/doctors (cahier section 7/24.4). Every route is
// DOCTOR-only; the service layer further scopes everything to the connected
// doctor's own profile (R9 — "Le médecin ne voit que ses patients").
const router = Router();
router.use(authenticate, authorize('DOCTOR'));

router.get('/me/today', validate(doctorDayQuerySchema), controller.today);
router.patch('/me/today/status', validate(bulkStatusSchema), controller.bulkStatus);
router.post('/me/status-batches/:id/undo', validate(undoBatchSchema), controller.undoBatch);
router.get('/me/history', validate(historySchema), controller.history);
router.get('/me/history/summary', validate(historySummarySchema), controller.historySummary);

export default router;
